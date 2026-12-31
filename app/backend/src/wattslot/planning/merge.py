"""Fusion « passé gelé / futur recalculé » de deux plans d'une même journée.

Réécriture de ``fusion_planning.py`` (v1), son oracle dans les tests. Le calcul tourne
chaque heure et ne décide que les heures à partir de l'heure d'exécution. La fusion recolle
ce futur au passé du plan précédent de la même journée : avant l'heure d'exécution, tout vient
du plan précédent, ensuite du nouveau. Un plan d'une autre journée n'est pas fusionné.

- **Champs horaires** (surplus, net, production, ligne de base, résidu réseau) : découpe.
- **Batterie** : mouvements et SoC découpés ; SoC initial du tout premier calcul du jour.
- **Piscine** : modes découpés heure par heure, segments reconstruits.
- **Équipements** : un bloc commencé avant l'heure d'exécution est gelé, sauf si sa tâche a
  été retirée de HA sans que l'équipement ait tourné (annulation), ou si son cycle réel a
  démarré : le nouveau calcul le recale alors sur ce démarrage (écart à la v1).
  Ce bloc recalé garde le créneau annoncé avant le lancement (``annonce``,
  ``keep_announced``) : c'est lui que la frise montre comme « prévu ».
- **Avertissements** : réunion sans doublon.

Le plan suit le format de la v1 (sortie du moteur, ``engine.output``), lu par le dashboard.
"""

import json
from collections.abc import Mapping
from datetime import date
from typing import Any

from wattslot.planning.cycles import RECOGNIZED_FRACTION, Segment
from wattslot.planning.plan import BATTERY as BATTERY
from wattslot.planning.plan import POOL as POOL
from wattslot.planning.plan import Plan as DayPlan
from wattslot.planning.reference import ident

HOURLY_FIELDS = (
    "surplus_horaire",
    "net_horaire_signe",
    "production_solaire_horaire",
    "consommation_baseline_horaire",
)

# Achat prévu pour charger la batterie (``full_charge.set_apart``), absent sans charge réglée.
GRID_CHARGE = "charge_reseau_horaire"

# Petits échanges avec le réseau pendant la charge de la batterie (``grid_slips``) : « soutire » et
# « injecte », par heure ; absents tant qu'ils ne sont pas appris.
SLIPS = "petits_echanges_reseau"

# Échange prévu avec le réseau : fusionné à part (``merge_exchange``).
RESIDUAL = "residu_reseau_horaire"

PHASE_RESIDUAL = "residu_reseau_par_phase"

Plan = dict[str, Any]


def merge_hourly(
    old: Mapping[int, Any] | None, new: Mapping[int, Any] | None, first_hour: int
) -> dict[int, Any]:
    return {
        **{h: v for h, v in (old or {}).items() if h < first_hour},
        **{h: v for h, v in (new or {}).items() if h >= first_hour},
    }


def merge_exchange(
    old: Mapping[int, Any] | None, new: Mapping[int, Any] | None, first_hour: int
) -> dict[int, Any]:
    """Échange prévu avec le réseau : comme ``merge_hourly``, sauf pour l'heure du calcul, gardée
    du plan précédent quand il la chiffrait (écart à la v1). Le nouveau calcul compte pour elle
    la prévision de l'heure entière moins l'échange de la batterie *mesuré* depuis son début
    (``simulation.simulate``) : au calcul de :59, une heure moins ensoleillée ou plus chargée
    que prévu donnait une injection « prévue » qui n'a jamais été dans aucun plan (0,8 kWh de
    surplus prévu, 0,28 kWh chargé en vrai : 0,52 kWh d'injection, constaté le 13/11/2026). Le
    prévu d'une heure passée reste ainsi celui d'avant son début."""
    merged = merge_hourly(old, new, first_hour)
    if old and first_hour in old:
        merged[first_hour] = old[first_hour]
    return merged


def pool_modes(segments: list[dict[str, Any]] | None) -> dict[int, str]:
    modes: dict[int, str] = {}
    for segment in segments or []:
        for hour in range(segment["heure_debut"], segment["heure_fin"]):
            modes[hour] = segment["mode"]
    return modes


def pool_segments(modes: Mapping[int, str]) -> list[dict[str, Any]]:
    """Segments contigus sur la journée ; une heure absente compte comme arrêt."""
    if not modes:
        return []
    segments = []
    since = 0
    current: str | None = modes.get(0, "off")
    for hour in range(1, 25):
        mode = modes.get(hour, "off") if hour < 24 else None
        if mode != current:
            segments.append({"heure_debut": since, "heure_fin": hour, "mode": current})
            since, current = hour, mode
    return segments


def _merge_pool(
    old: dict[str, Any] | None, new: dict[str, Any] | None, first_hour: int
) -> dict[str, Any] | None:
    if old is None and new is None:
        return None
    old_modes = pool_modes(old["segments"]) if old else {}
    new_modes = pool_modes(new["segments"]) if new else {}
    modes = {
        **{h: m for h, m in old_modes.items() if h < first_hour},
        **{h: m for h, m in new_modes.items() if h >= first_hour},
    }
    base = new or old
    assert base is not None
    merged = {**base, "segments": pool_segments(modes)}
    if any(mode != "off" for mode in modes.values()) and _says_off(merged):
        # Le dernier calcul ne voit plus d'heure à faire tourner (« à l'arrêt toute la
        # journée »), mais la journée garde une heure passée : l'explication du calcul qui
        # l'a placée, sinon celle du dernier calcul sans la raison « à l'arrêt » (« 9h-10h.
        # À l'arrêt toute la journée. », constaté le 23/11/2026).
        if old is not None and old.get("explication") and not _says_off(old):
            merged["explication"] = old["explication"]
        else:
            explanation = merged["explication"]
            kept = [r for r in explanation["raisons"] if r.get("code") != "runtime_off"]
            merged["explication"] = {**explanation, "raisons": kept}
    return merged


def _says_off(item: Mapping[str, Any]) -> bool:
    """L'explication de l'élément dit-elle qu'aucune heure n'est prévue ?"""
    reasons = (item.get("explication") or {}).get("raisons") or []
    return any(isinstance(r, Mapping) and r.get("code") == "runtime_off" for r in reasons)


def _merge_battery(
    old: dict[str, Any] | None, new: dict[str, Any] | None, first_hour: int
) -> dict[str, Any] | None:
    if new is None:
        return old
    if old is None:
        return new
    movements = [m for m in old.get("mouvements", []) if m["heure"] < first_hour] + [
        m for m in new.get("mouvements", []) if m["heure"] >= first_hour
    ]
    soc = merge_hourly(old.get("soc_horaire_kwh", {}), new.get("soc_horaire_kwh", {}), first_hour)
    charged = sum(m["energie_kwh"] for m in movements if m["action"] == "charge")
    discharged = sum(m["energie_kwh"] for m in movements if m["action"] == "decharge")
    # Calcul par phase : chaque groupe de batteries fusionné de même, quand le nouveau plan
    # les distingue encore.
    before = {group["phase"]: group for group in old.get("groupes") or []}
    groups = [
        {
            **group,
            "mouvements": [
                m
                for m in before.get(group["phase"], {}).get("mouvements", [])
                if m["heure"] < first_hour
            ]
            + [m for m in group.get("mouvements", []) if m["heure"] >= first_hour],
            **(
                {
                    "soc_horaire_kwh": merge_hourly(
                        before.get(group["phase"], {}).get("soc_horaire_kwh", {}),
                        group["soc_horaire_kwh"],
                        first_hour,
                    )
                }
                if "soc_horaire_kwh" in group
                else {}
            ),
        }
        for group in new.get("groupes") or []
    ]
    return {
        **new,
        **({"groupes": groups} if groups else {}),
        "mouvements": movements,
        "soc_horaire_kwh": soc,
        "energie_chargee_kwh": round(charged, 3),
        "energie_dechargee_kwh": round(discharged, 3),
        # Point de départ du jour : celui du tout premier calcul, pas l'état « maintenant ».
        "soc_initial_kwh": old.get("soc_initial_kwh", new.get("soc_initial_kwh")),
        "soc_final_kwh": soc.get(23, new.get("soc_final_kwh", old.get("soc_final_kwh"))),
    }


def _about(warning: Any, placed: set[str]) -> bool:
    """Avertissement d'un calcul précédent sur un équipement que le plan place désormais
    (profil devenu disponible, temps suffisant…) ou qui n'est plus demandé : périmé, il n'est
    pas gardé."""
    if not isinstance(warning, dict):
        return False
    return warning.get("params", {}).get("equipement") in placed


def _asked(plan: Mapping[str, Any]) -> set[str]:
    """Équipements qui ont une tâche dans l'état du plan, datée ou en attente."""
    tasks = [*(plan.get("taches_placees") or []), *(plan.get("taches_en_attente") or [])]
    return {str(t["summary"]) for t in tasks if isinstance(t, Mapping) and "summary" in t}


def _deduplicated(warnings: list[Any]) -> list[Any]:
    """Sans doublon, ordre préservé (avertissements structurés ou anciens textes)."""
    seen: dict[Any, Any] = {}
    for warning in warnings:
        key = (
            json.dumps(warning, sort_keys=True, ensure_ascii=False)
            if isinstance(warning, dict)
            else warning
        )
        seen.setdefault(key, warning)
    return list(seen.values())


def merge_planning(
    old: list[dict[str, Any]] | None,
    new: list[dict[str, Any]] | None,
    first_hour: int,
    active_tasks: set[str] | None = None,
    real_segments: Mapping[str, list[Segment]] | None = None,
    chosen: set[str] | None = None,
    unfollowed: frozenset[str] = frozenset(),
) -> list[dict[str, Any]]:
    """Équipements du plan fusionné.

    Un élément est reconnu à son identité : le nom de son équipement, avec son rang à partir du
    deuxième cycle du même équipement dans la journée (``reference.ident``).

    ``active_tasks`` : identités des tâches actives d'après la dernière lecture de HA (None :
    pas de filtre). Une tâche retirée n'est plus gelée, sauf si son équipement a tourné
    aujourd'hui (cycle réel reconnu dans ``real_segments``, que ne prend pas déjà un autre
    cycle lancé du même équipement) : tâche terminée, pas annulée. ``chosen`` : noms des
    équipements dont l'utilisateur a choisi le départ, et identités des blocs libérés — leur
    ancien créneau passé n'est pas gelé, le nouveau plan l'emporte.
    """
    old_by_name = {_ident(item): item for item in old or []}
    new_by_name = {_ident(item): item for item in new or []}
    merged: list[dict[str, Any]] = []
    battery = _merge_battery(old_by_name.get(BATTERY), new_by_name.get(BATTERY), first_hour)
    if battery:
        merged.append(battery)
    # Durées à placer (filtration…) : reconnues à leurs segments, modes fusionnés heure par heure.
    runtimes = [
        name
        for name, item in {**old_by_name, **new_by_name}.items()
        if "segments" in item and name != BATTERY
    ]
    for name in runtimes:
        runtime = _merge_pool(old_by_name.get(name), new_by_name.get(name), first_hour)
        if runtime:
            merged.append(runtime)
    for name in (set(old_by_name) | set(new_by_name)) - {BATTERY, *runtimes}:
        old_item = old_by_name.get(name)
        still_active = (
            active_tasks is None
            or name in active_tasks
            or (old_item is not None and _ran(old_item, name, new_by_name, real_segments))
        )
        device = (old_item or new_by_name[name])["equipement"]
        if (
            old_item
            and old_item["heure_debut"] < first_hour
            and still_active
            and (chosen is None or (name not in chosen and device not in chosen))
            and name not in unfollowed
            and not _launched(new_by_name.get(name))
        ):
            merged.append(old_item)  # commencé ou décidé dans le passé : gelé
        elif name in new_by_name:
            merged.append(new_by_name[name])
        elif (
            old_item
            and still_active
            and name not in unfollowed
            and old_item["heure_debut"] <= first_hour
        ):
            # Une recommandation non suivie qui ne tient plus aujourd'hui n'est pas gardée
            # à son ancienne heure : l'appareil n'a pas tourné. Écart à la v1 : un bloc encore
            # à venir que le nouveau calcul ne place plus n'est pas gardé non plus ; il
            # restait affiché à son ancienne heure à côté de l'avertissement « non placé »
            # (sèche-linge annoncé à 11 h, constaté le 20/11/2026).
            merged.append(old_item)
        # sinon : tâche annulée dans HA, et plus proposée par le nouveau calcul
    return merged


def _ident(item: Mapping[str, Any]) -> str:
    return ident(item["equipement"], item.get("rang"))


ANNOUNCED = "annonce"  # créneau annoncé d'un cycle lancé : ``debut_min`` et ``fin_min``


def _bounds(item: Mapping[str, Any]) -> tuple[int, int]:
    """(début, fin) du bloc en minutes, comme ``views.timeline.cycle_bounds``."""
    cycle_min = item.get("duree_cycle_min") or (item["heure_fin"] - item["heure_debut"]) * 60
    start = item.get("debut_min", item["heure_debut"] * 60)
    return start, item.get("fin_min", min(24 * 60, start + round(cycle_min)))


def keep_announced(
    planning: list[dict[str, Any]], before: list[dict[str, Any]] | None
) -> list[dict[str, Any]]:
    """Blocs de ``planning``, ceux d'un cycle lancé portant le créneau annoncé avant son
    lancement (``annonce``), lu dans le plan précédent ``before``.

    Le bloc d'un cycle lancé est recalé sur son démarrage réel, et sa fin suit le cycle. La
    frise en tirait son crochet « prévu », qui collait donc toujours au réel : un lave-vaisselle
    annoncé à 2 h et lancé à 2 h 11 se lisait « prévu 2 h 11 », un chauffe-eau plus long que
    d'habitude « prévu » jusqu'à sa fin réelle (constaté le 25/11/2026). L'annonce est prise
    une fois, au premier calcul qui voit le cycle lancé, puis recopiée de plan en plan. Sans
    plan précédent pour ce cycle, ou lancé avant cette version : pas d'annonce.
    """
    by_ident = {_ident(item): item for item in before or [] if "equipement" in item}
    found: list[dict[str, Any]] = []
    for item in planning:
        old = by_ident.get(_ident(item)) if "equipement" in item else None
        if not _launched(item) or ANNOUNCED in item or old is None:
            found.append(item)
        elif ANNOUNCED in old:
            found.append({**item, ANNOUNCED: dict(old[ANNOUNCED])})
        elif not _launched(old) and "heure_debut" in old:
            start, end = _bounds(old)
            found.append({**item, ANNOUNCED: {"debut_min": start, "fin_min": end}})
        else:
            found.append(item)
    return found


def _ran(
    old_item: Mapping[str, Any],
    name: str,
    new_by_name: Mapping[str, Mapping[str, Any]],
    real_segments: Mapping[str, list[Segment]] | None,
) -> bool:
    """L'équipement d'un ancien bloc a-t-il tourné pour lui : une activité reconnue (même
    seuil que le recalage) de plus que celles déjà prises par ses autres cycles lancés."""
    device = old_item["equipement"]
    threshold = RECOGNIZED_FRACTION * (old_item.get("energie_kwh") or 0.0)
    recognized = [
        s
        for s in (real_segments or {}).get(device, [])
        if s.energy_kwh >= threshold and s.energy_kwh > 0
    ]
    others = sum(
        1
        for other, item in new_by_name.items()
        if other != name and item.get("equipement") == device and _launched(item)
    )
    return len(recognized) > others


def _launched(item: Mapping[str, Any] | None) -> bool:
    """Bloc d'un cycle lancé, recalé par le nouveau calcul sur son démarrage réel : il remplace
    le bloc gelé, dont la fin ne suivait plus le cycle (pas dans la v1)."""
    reasons = ((item or {}).get("explication") or {}).get("raisons") or []
    return any(r.get("code") == "launched" for r in reasons if isinstance(r, Mapping))


def is_launched(item: Mapping[str, Any]) -> bool:
    """Bloc d'un cycle lancé (recalé sur son démarrage réel)."""
    return _launched(item)


def merge_plans(
    new: Plan,
    old: Plan | None,
    first_hour: int,
    real_segments: Mapping[str, list[Segment]] | None = None,
    chosen: set[str] | None = None,
    unfollowed: frozenset[str] = frozenset(),
    elsewhere: frozenset[str] = frozenset(),
) -> Plan:
    """Plan complet de la journée : passé de ``old``, futur de ``new``. ``chosen`` : noms des
    équipements dont l'utilisateur a choisi le départ aujourd'hui — leur ancien créneau passé
    n'est pas gelé, le nouveau plan les tient. ``elsewhere`` : identités des tâches en attente
    affectées à un autre jour — pas actives aujourd'hui, leur ancien bloc n'est pas gardé."""
    if not old or old.get("date_cible") != new.get("date_cible"):
        return new
    merged = dict(new)
    for field in (*HOURLY_FIELDS, *([GRID_CHARGE] if old.get(GRID_CHARGE) else [])):
        merged[field] = merge_hourly(old.get(field, {}), new.get(field, {}), first_hour)
    merged[RESIDUAL] = merge_exchange(old.get(RESIDUAL, {}), new.get(RESIDUAL, {}), first_hour)
    if SLIPS in new or SLIPS in old:
        past, future = old.get(SLIPS) or {}, new.get(SLIPS) or {}
        merged[SLIPS] = {
            side: merge_exchange(past.get(side), future.get(side), first_hour)
            for side in ("soutire", "injecte")
        }
    if PHASE_RESIDUAL in new:  # échange de chaque phase : heure par heure, comme le total
        before = old.get(PHASE_RESIDUAL) or {}
        merged[PHASE_RESIDUAL] = {
            phase: merge_exchange(before.get(phase), hourly, first_hour)
            for phase, hourly in new[PHASE_RESIDUAL].items()
        }
    day = new.get("date_cible")
    day_iso = day.isoformat() if isinstance(day, date) else day
    active = {
        ident(t["summary"], t.get("rang"))
        for t in new.get("taches_placees", [])
        if t.get("due") == day_iso
    } | {ident(t["summary"], t.get("rang")) for t in new.get("taches_en_attente", [])}
    # Tâche affectée à un autre jour : son bloc d'un plan précédent restait gelé à son ancienne
    # heure (deux chauffe-eau et deux lave-linge le 09/12/2026, les seconds affectés au 10).
    active -= elsewhere
    merged["planning"] = merge_planning(
        old.get("planning", []),
        new.get("planning", []),
        first_hour,
        active,
        real_segments,
        chosen,
        unfollowed,
    )
    placed = {item["equipement"] for item in merged["planning"]}
    # Équipements qui avaient une tâche au calcul précédent et n'en ont plus (demande annulée
    # ou faite, tâche retirée de la liste) sans être dans le plan : leurs avertissements sont
    # périmés. L'avertissement d'une demande annulée restait affiché jusqu'à minuit (essai du
    # 22/11/2026). Les avertissements des autres éléments (durées à placer, besoins d'énergie,
    # prévision) ne sont pas concernés : ils n'ont pas de tâche.
    gone = _asked(old) - _asked(new) - placed
    merged["avertissements"] = _deduplicated(
        [w for w in old.get("avertissements", []) if not _about(w, placed | gone)]
        + new.get("avertissements", [])
    )
    merged["avertissements_prevision"] = _deduplicated(
        old.get("avertissements_prevision", []) + new.get("avertissements_prevision", [])
    )
    return merged


def merge_day(
    new: DayPlan,
    old: DayPlan | None,
    first_hour: int,
    real_segments: Mapping[str, list[Segment]] | None = None,
    chosen: set[str] | None = None,
) -> DayPlan:
    """``merge_plans`` sur des plans typés (algorithme de la v1, sur leur format de la v1)."""
    merged = merge_plans(
        new.to_v1(), old.to_v1() if old else None, first_hour, real_segments, chosen
    )
    return DayPlan.from_v1(merged)


def soc_at_hour_start(readings: Mapping[str, Any] | None, hour: int) -> float | None:
    """SoC mesuré (%) au début de l'heure : à minuit pour 0 h, sinon à la fin de l'heure
    précédente. None si la mesure manque."""
    readings = readings or {}
    if hour == 0:
        return readings.get("soc_pct_minuit")
    by_hour = readings.get("soc_pct_fin_heure") or {}
    return by_hour.get(hour - 1, by_hour.get(str(hour - 1)))
