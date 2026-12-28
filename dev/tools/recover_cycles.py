"""Récupération de cycles détaillés d'une instance de WattSlot vers une autre.

Jusqu'à la 1.0.4, chaque reprise de l'historique d'un capteur effaçait le journal des cycles
(``appliance_days``) : une instance d'essai créée plus tard peut avoir gardé des journées que
l'instance habituelle a perdues. Ce script recopie ces journées, et rien d'autre : ni mesure, ni
réglage, ni prévision, ni plan.

    python recover_cycles.py inventaire --production P --essai E
    python recover_cycles.py simuler    --production P --essai E --sortie DOSSIER
    python recover_cycles.py appliquer  --production P --essai E --sortie DOSSIER --plan EMPREINTE
    python recover_cycles.py annuler    --production P --sortie DOSSIER

``P`` et ``E`` : fichiers ``wattslot.db``. ``--appareils-production`` et ``--appareils-essai`` :
réponses de ``/api/home`` des deux instances, enregistrées en JSON ; un appareil n'est retenu que
si sa clé **et** ses capteurs sont les mêmes des deux côtés.

``inventaire`` et ``simuler`` ouvrent les deux bases en lecture seule ; la simulation travaille sur
une copie en mémoire. ``appliquer`` refuse de commencer sans l'empreinte rendue par ``simuler`` (les
bases ont-elles changé depuis ?), copie la base entière dans ``DOSSIER`` et garde les lignes
d'avant. ``annuler`` ne remet que ces lignes-là : les mesures arrivées depuis restent.

Une journée est recopiée seulement si elle est détaillée dans l'essai (brut ou quarts d'heure), et
qu'en production elle est absente, ou reconstituée sur les heures avec des cycles que le détail
couvre tous, à la même énergie près. Une journée détaillée en production n'est jamais touchée.

S'exécute avec le Python de l'application (paquet ``wattslot``), l'instance habituelle arrêtée
pour ``appliquer`` et ``annuler``.
"""

import argparse
import hashlib
import json
import sqlite3
import sys
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

from wattslot.cycle_history import shown
from wattslot.detection import DeviceKind
from wattslot.house_history import USUAL_DAYS, usual_of
from wattslot.planning.appliances import Cycle, profile_from_cycles
from wattslot.planning.journal import (
    HOURS,
    PROFILE_DAYS,
    QUARTERS,
    RAW,
    RECHECK,
    Appliance,
    CycleJournal,
    _decode,
)
from wattslot.storage.database import schema_version

DETAILED = frozenset({RAW, QUARTERS, RECHECK})
MARGIN = timedelta(hours=1)  # une heure entamée : bornes d'un cycle reconstitué
KWH_MARGIN, KWH_SHARE = 0.15, 0.10  # écart d'énergie admis entre le détail et les heures
BACKUP, UNDO, REPORT = "production-avant.db", "annulation.json", "simulation.json"
Row = tuple[str, str]  # source, cycles en JSON
Key = tuple[str, str]  # clé de l'appareil, jour


class Refused(Exception):
    """Rien n'a été modifié."""


@dataclass(frozen=True)
class Copy:
    key: Key
    new: Row
    old: Row | None


def read_only(path: Path) -> sqlite3.Connection:
    """Base ouverte sans pouvoir y écrire, l'application tournant ou non."""
    if not path.is_file():
        raise Refused(f"base introuvable : {path}")
    uri = path.resolve().as_uri()
    # Sans journal d'écriture à côté, une base à l'arrêt sur un disque en lecture seule ne
    # s'ouvre que déclarée immuable.
    alone = not path.with_name(path.name + "-wal").exists()
    connection = sqlite3.connect(f"{uri}?mode=ro{'&immutable=1' if alone else ''}", uri=True)
    connection.execute("SELECT 1 FROM appliance_days LIMIT 1").fetchall()
    return connection


def rows_of(database: sqlite3.Connection) -> dict[Key, Row]:
    found = database.execute("SELECT device_key, day, source, cycles FROM appliance_days")
    return {(key, day): (source, cycles) for key, day, source, cycles in found}


def sensors_of(path: Path) -> dict[str, frozenset[tuple[str, str]]]:
    """Clé → capteurs (rôle, entité) d'une réponse de ``/api/home``."""
    home = json.loads(path.read_text(encoding="utf-8"))
    return {
        device["key"]: frozenset((s["role"], s["entity_id"]) for s in device["sensors"])
        for device in home["devices"]
    }


def same_devices(production: Path, trial: Path) -> frozenset[str]:
    a, b = sensors_of(production), sensors_of(trial)
    return frozenset(key for key in a.keys() & b.keys() if a[key] and a[key] == b[key])


def _overlap(a: Cycle, b: Cycle, margin: timedelta = timedelta()) -> bool:
    return a.start < b.end + margin and b.start < a.end + margin


def judge(new: Row, old: Row | None, around: Sequence[Cycle]) -> str | None:
    """Pourquoi ne pas recopier cette journée ; ``None`` : à recopier. ``around`` : cycles de la
    veille et du lendemain en production."""
    source, text = new
    cycles = _decode(text)
    if source not in DETAILED:
        return "essai_non_detaille"
    if old is not None and old[0] in DETAILED:
        return "deja_detaille"
    if source == RECHECK and not cycles:
        return "essai_a_revoir"  # vide et douteuse : elle ne dit pas « aucun cycle »
    if any(_overlap(a, b) for a in cycles for b in around):
        return "chevauche_un_voisin"
    if old is None:
        return None
    blocks = _decode(old[1])
    # Le détail écarte un cycle coupé par minuit, les heures le gardent : ne rien perdre.
    if not all(any(_overlap(block, c, MARGIN) for c in cycles) for block in blocks):
        return "cycle_non_couvert"
    before, after = sum(c.energy_kwh for c in blocks), sum(c.energy_kwh for c in cycles)
    if abs(before - after) > max(KWH_MARGIN, before * KWH_SHARE):
        return "energie_differente"
    if not cycles:
        return "rien_a_gagner"
    return None


def plan_of(
    production: dict[Key, Row], trial: dict[Key, Row], devices: frozenset[str] | None, today: date
) -> tuple[list[Copy], dict[Key, str]]:
    """Journées à recopier, et celles laissées avec leur raison."""
    copies: list[Copy] = []
    left: dict[Key, str] = {}
    for (key, day), new in sorted(trial.items()):
        old = production.get((key, day))
        if new[0] not in DETAILED:
            continue
        if devices is not None and key not in devices:
            left[key, day] = "appareil_different"
            continue
        if date.fromisoformat(day) >= today:
            left[key, day] = "jour_en_cours"
            continue
        near = [date.fromisoformat(day) + timedelta(days=k) for k in (-1, 1)]
        around = [
            cycle
            for other in near
            if (row := production.get((key, other.isoformat()))) is not None
            for cycle in _decode(row[1])
        ]
        reason = judge(new, old, around)
        if reason is None:
            copies.append(Copy((key, day), new, old))
        else:
            left[key, day] = reason
    return copies, left


def fingerprint(copies: Iterable[Copy]) -> str:
    content = json.dumps([[*c.key, *c.new, *(c.old or ("", ""))] for c in copies])
    return hashlib.sha256(content.encode()).hexdigest()[:16]


def write(database: sqlite3.Connection, copies: Sequence[Copy]) -> None:
    """Recopie en une seule transaction ; chaque ligne doit être restée telle que prévue."""
    try:
        database.execute("BEGIN IMMEDIATE")
        for copy in copies:
            found = database.execute(
                "SELECT source, cycles FROM appliance_days WHERE device_key = ? AND day = ?",
                copy.key,
            ).fetchone()
            if found != copy.old:
                raise Refused(f"la journée {copy.key[1]} a changé pendant l'opération")
            database.execute(
                "INSERT INTO appliance_days VALUES (?, ?, ?, ?) ON CONFLICT(device_key, day) "
                "DO UPDATE SET source = excluded.source, cycles = excluded.cycles",
                (*copy.key, *copy.new),
            )
        database.execute("COMMIT")
    except BaseException:
        if database.in_transaction:
            database.execute("ROLLBACK")
        raise


def undo(database: sqlite3.Connection, copies: Sequence[Copy]) -> tuple[int, int]:
    """Remet les lignes d'avant ; rend celles remises et celles laissées, mesurées depuis."""
    done = left = 0
    with database:
        for copy in copies:
            found = database.execute(
                "SELECT source, cycles FROM appliance_days WHERE device_key = ? AND day = ?",
                copy.key,
            ).fetchone()
            # La maintenance peut marquer la journée à revoir : ses cycles, eux, sont les mêmes.
            if found is None or found[1] != copy.new[1]:
                left += 1
            elif copy.old is None:
                database.execute(
                    "DELETE FROM appliance_days WHERE device_key = ? AND day = ?", copy.key
                )
                done += 1
            else:
                database.execute(
                    "UPDATE appliance_days SET source = ?, cycles = ? "
                    "WHERE device_key = ? AND day = ?",
                    (*copy.old, *copy.key),
                )
                done += 1
    return done, left


def in_memory(database: sqlite3.Connection) -> sqlite3.Connection:
    copy = sqlite3.connect(":memory:", isolation_level=None)
    database.backup(copy)
    return copy


def state_of(
    database: sqlite3.Connection, keys: Iterable[str], zone: ZoneInfo, today: date
) -> dict[str, dict[str, Any]]:
    """Ce que les écrans et l'apprentissage tireraient de cette base, par appareil."""
    journal = CycleJournal(database, cast(Any, SimpleNamespace(zone=zone)), cast(Any, None))
    found: dict[str, dict[str, Any]] = {}
    for key in keys:
        appliance = Appliance(key, key, DeviceKind.OTHER_LOAD, (), ())
        begin = date(2000, 1, 1)
        measured = journal.cycles(appliance, begin, today)
        every = shown([*measured, *journal.hourly_cycles(appliance, begin, today)])
        months: dict[str, list[float]] = defaultdict(lambda: [0, 0.0, 0])
        for cycle in every:
            month = months[cycle.start.astimezone(zone).strftime("%Y-%m")]
            month[0] += 1
            month[1] = round(month[1] + cycle.energy_kwh, 3)
            month[2] += cycle.hourly
        recent = journal.cycles(appliance, today - timedelta(days=PROFILE_DAYS), today)
        profile = profile_from_cycles(recent)
        since = datetime.combine(today, datetime.min.time(), zone) - timedelta(days=USUAL_DAYS)
        usual = usual_of([c for c in measured if c.start >= since])
        ordered = sorted(every, key=lambda c: c.start)
        found[key] = {
            "cycles": len(every),
            "rebuilt": sum(c.hourly for c in every),
            "months": dict(sorted(months.items())),
            "profile": [len(profile.cycles), profile.energy_kwh, profile.duration_min],
            "usual": usual and [usual.cycles, usual.energy_kwh, usual.minutes, usual.mean_w],
            "overlaps": sum(_overlap(a, b) for a, b in pairwise(ordered)),
        }
    return found


def inventory(rows: dict[Key, Row]) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    for key in sorted({key for key, _ in rows}):
        days = {day: row for (one, day), row in rows.items() if one == key}
        detailed = [day for day, row in days.items() if row[0] in DETAILED]
        found[key] = {
            "days": dict(Counter(row[0] for row in days.values())),
            "detailed_since": min(detailed, default=None),
            "cycles": sum(len(_decode(days[day][1])) for day in detailed),
        }
    return found


def _compared(
    production: sqlite3.Connection, trial: sqlite3.Connection, args: argparse.Namespace
) -> tuple[list[Copy], dict[Key, str], frozenset[str] | None]:
    devices = None
    if args.appareils_production and args.appareils_essai:
        devices = same_devices(args.appareils_production, args.appareils_essai)
    return *plan_of(rows_of(production), rows_of(trial), devices, args.jour), devices


def _maintained(database: sqlite3.Connection) -> None:
    """Ce que fait une reprise de l'historique (``Aggregator._record_import``)."""
    database.execute("UPDATE appliance_days SET source = ? WHERE source = ?", (RECHECK, QUARTERS))


def simulate(
    production: sqlite3.Connection, trial: sqlite3.Connection, args: argparse.Namespace
) -> dict[str, Any]:
    copies, left, devices = _compared(production, trial, args)
    zone, keys = ZoneInfo(args.fuseau), sorted({c.key[0] for c in copies})
    copy = in_memory(production)
    original = rows_of(copy)
    before = state_of(copy, keys, zone, args.jour)
    write(copy, copies)
    changed = rows_of(copy)
    after = state_of(copy, keys, zone, args.jour)
    again, _ = plan_of(changed, rows_of(trial), devices, args.jour)
    touched = {c.key for c in copies}
    _maintained(copy)
    maintained = state_of(copy, keys, zone, args.jour)
    done, _ = undo(copy, copies)
    back = {k: v for k, v in rows_of(copy).items() if k in touched}
    checks = {
        "detail_de_production_intact": all(
            changed[k] == v for k, v in original.items() if v[0] in DETAILED
        ),
        "autres_journees_intactes": all(
            changed.get(k) == v for k, v in original.items() if k not in touched
        ),
        "aucune_journee_retiree": original.keys() <= changed.keys(),
        "aucun_chevauchement_ajoute": all(
            after[k]["overlaps"] <= before[k]["overlaps"] for k in keys
        ),
        "aucun_cycle_perdu": all(after[k]["cycles"] >= before[k]["cycles"] for k in keys),
        "second_passage_sans_effet": not again,
        "conserve_apres_une_reprise": maintained == after,
        "annulation_exacte": done == len(copies)
        and back == {k: v for k, v in original.items() if k in touched},
    }
    return {
        "fingerprint": fingerprint(copies),
        "copies": [[*c.key, c.new[0], c.old[0] if c.old else None] for c in copies],
        "left": dict(Counter(left.values())),
        "left_days": [[*key, reason] for key, reason in left.items() if reason != "deja_detaille"],
        "before": before,
        "after": after,
        "checks": checks,
        # Le correctif du lot 8 inscrit des journées ``hours``. Sans lui, l'application efface le
        # journal à la prochaine reprise.
        "safe_version": any(source == HOURS for source, _ in original.values()),
        "same_schema": schema_version(production) == schema_version(trial),
        "same_devices": devices is not None,
    }


def apply(args: argparse.Namespace) -> list[Copy]:
    trial = read_only(args.essai)
    source = read_only(args.production)
    result = simulate(source, trial, args)
    if not result["same_schema"]:
        raise Refused("les deux instances n'ont pas la même version de la base")
    if not result["safe_version"]:
        raise Refused(
            "l'instance habituelle n'a pas encore tourné avec la version corrigée : elle "
            "effacerait les cycles recopiés à la prochaine reprise de l'historique"
        )
    if not result["same_devices"]:
        raise Refused("les appareils des deux instances doivent être comparés")
    if not all(result["checks"].values()):
        raise Refused("un contrôle de la simulation a échoué")
    copies, _, _ = _compared(source, trial, args)
    if not copies:
        return []
    if result["fingerprint"] != args.plan:
        raise Refused("les bases ont changé depuis la simulation : relancez-la")
    args.sortie.mkdir(parents=True, exist_ok=True)
    backup, record = args.sortie / BACKUP, args.sortie / UNDO
    if backup.exists() or record.exists():
        raise Refused(f"{args.sortie} contient déjà une récupération : choisissez un autre dossier")
    saved = sqlite3.connect(backup)
    source.backup(saved)
    healthy = saved.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    complete = rows_of(saved) == rows_of(source)
    saved.close()
    source.close()
    if not (healthy and complete):
        raise Refused("la sauvegarde n'est pas lisible")
    record.write_text(
        json.dumps([[c.key, c.new, c.old] for c in copies], ensure_ascii=False), encoding="utf-8"
    )
    target = sqlite3.connect(args.production, timeout=10, isolation_level=None)
    try:
        write(target, copies)
        if target.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise RuntimeError("base abîmée : remettez la sauvegarde en place")
    except BaseException:
        record.unlink()  # rien n'a été écrit : rien à annuler
        raise
    finally:
        target.close()
    return copies


def revert(args: argparse.Namespace) -> tuple[int, int]:
    record = args.sortie / UNDO
    if not record.is_file():
        raise Refused(f"aucune récupération à annuler dans {args.sortie}")
    copies = [
        Copy(cast(Key, tuple(key)), cast(Row, tuple(new)), cast(Row, tuple(old)) if old else None)
        for key, new, old in json.loads(record.read_text(encoding="utf-8"))
    ]
    target = sqlite3.connect(args.production, timeout=10)
    try:
        return undo(target, copies)
    finally:
        target.close()


REASONS = {
    "deja_detaille": "déjà détaillées en production, laissées",
    "essai_a_revoir": "vides et douteuses dans l'essai, laissées",
    "chevauche_un_voisin": "recouvrent un cycle voisin, laissées",
    "cycle_non_couvert": "un cycle connu par les heures manque au détail, laissées",
    "energie_differente": "énergies trop différentes, laissées",
    "rien_a_gagner": "sans cycle des deux côtés, laissées",
    "appareil_different": "appareil ou capteurs différents, laissées",
    "jour_en_cours": "journée en cours, laissées",
}


def _print_simulation(result: dict[str, Any]) -> None:
    copies = result["copies"]
    print(f"Journées à recopier : {len(copies)}")
    print(f"  absentes en production : {sum(c[3] is None for c in copies)}")
    print(f"  reconstituées sur les heures : {sum(c[3] is not None for c in copies)}")
    for reason, count in sorted(result["left"].items()):
        print(f"  {REASONS[reason]} : {count}")
    for key, before in result["before"].items():
        after = result["after"][key]
        print(f"\n{key}")
        for name, one in (("avant", before), ("après", after)):
            print(
                f"  {name} : {one['cycles']} cycles, dont {one['rebuilt']} reconstitués ; "
                f"profil 30 jours {one['profile']} ; habitude {one['usual']}"
            )
        for month in sorted(before["months"].keys() | after["months"].keys()):
            a, b = (x["months"].get(month, [0, 0.0, 0]) for x in (before, after))
            if a != b:
                print(f"  {month} : {a[0]} → {b[0]} cycles, {a[1]:.2f} → {b[1]:.2f} kWh")
    print("\nContrôles")
    for name, passed in result["checks"].items():
        print(f"  {'oui' if passed else 'NON'}  {name.replace('_', ' ')}")
    for name, text in (
        ("same_schema", "même version de la base des deux côtés"),
        ("safe_version", "version corrigée en production (sinon, la mettre à jour d'abord)"),
        ("same_devices", "appareils des deux instances comparés"),
    ):
        print(f"  {'oui' if result[name] else 'NON'}  {text}")
    print(f"\nEmpreinte du plan : {result['fingerprint']}")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("action", choices=["inventaire", "simuler", "appliquer", "annuler"])
    parser.add_argument("--production", type=Path, required=True)
    parser.add_argument("--essai", type=Path)
    parser.add_argument("--appareils-production", type=Path)
    parser.add_argument("--appareils-essai", type=Path)
    parser.add_argument("--sortie", type=Path)
    parser.add_argument("--plan", help="empreinte rendue par la simulation")
    parser.add_argument("--fuseau", default="Europe/Paris")
    args = parser.parse_args(argv)
    args.jour = datetime.now(UTC).astimezone(ZoneInfo(args.fuseau)).date()
    if args.action != "annuler" and args.essai is None:
        parser.error("--essai manque")
    if args.action != "inventaire" and args.sortie is None:
        parser.error("--sortie manque")
    try:
        if args.action == "inventaire":
            for name, path in (("Production", args.production), ("Essai", args.essai)):
                print(name)
                for key, one in inventory(rows_of(read_only(path))).items():
                    print(
                        f"  {key} : {one['cycles']} cycles détaillés depuis "
                        f"{one['detailed_since']} ; journées {one['days']}"
                    )
        elif args.action == "simuler":
            result = simulate(read_only(args.production), read_only(args.essai), args)
            args.sortie.mkdir(parents=True, exist_ok=True)
            (args.sortie / REPORT).write_text(
                json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8"
            )
            _print_simulation(result)
            return 0 if all(result["checks"].values()) else 1
        elif args.action == "appliquer":
            print(f"Journées recopiées : {len(apply(args))}")
        else:
            done, left = revert(args)
            print(f"Journées remises comme avant : {done} ; laissées, mesurées depuis : {left}")
    except Refused as error:
        print(f"Refusé : {error}. Rien n'a été modifié.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
