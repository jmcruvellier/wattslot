"""Départ imminent tenu, démarrage reconnu près de l'heure annoncée (11/12/2026).

Lave-linge annoncé à 10 h : le calcul de 9 h 59 l'a déplacé à 15 h, plus de solaire l'après-
midi, et le sèche-linge avec lui. L'utilisateur l'a lancé à 10 h 01 ; à 10 h 09, 0,08 kWh mesurés
pour un seuil de 0,14 kWh, le calcul le croyait encore à lancer et le laissait à 15 h."""

from dataclasses import replace
from datetime import datetime, timedelta

from tests.planning.test_announced_start import DEVICE, _morning, _plan, _slot
from wattslot.planning.cycles import Segment, is_recognized
from wattslot.planning.problem import HOLD_AHEAD_MIN, HOLD_LATE_MIN, _held, from_input

MORNING = datetime(2026, 12, 11, 9, 59)


def test_an_imminent_announced_start_is_held() -> None:
    assert _held(600, MORNING) == 600  # dans une minute
    assert _held(600, MORNING - timedelta(minutes=HOLD_AHEAD_MIN + 1)) is None  # trop tôt
    assert _held(600, MORNING + timedelta(minutes=HOLD_LATE_MIN)) == 600  # passé de peu
    assert _held(600, MORNING + timedelta(minutes=HOLD_LATE_MIN + 2)) is None  # pas suivi
    assert _held(None, MORNING) is None and _held(600, None) is None


def test_a_held_start_is_kept_whatever_the_gain() -> None:
    """Journée de 7 h 59, meilleur départ à 13 h : annoncé à 8 h, imminent, il est gardé ; le
    même départ annoncé loin du calcul ne l'est que sous la marge (test_announced_start)."""
    data = _morning()
    best = _slot(_plan(data))
    assert best.start_min is not None and best.start_min > 9 * 60

    held = replace(data, announced_starts={DEVICE: 8 * 60})
    task = next(t for t in from_input(held).tasks if t.name == DEVICE)
    slot = _slot(_plan(held))

    assert task.held_min == 8 * 60 and task.candidates() == [8 * 60]
    assert slot.start_min == 8 * 60
    assert slot.explanation is not None
    assert slot.explanation.reasons[0].code == "announced_kept"
    # D'autres départs restent proposés : on voit ce que l'on y gagnerait.
    assert slot.explanation.alternatives


def test_a_start_chosen_by_the_user_is_not_held() -> None:
    data = replace(_morning(), chosen_starts={DEVICE: 900}, announced_starts={DEVICE: 8 * 60})

    task = next(t for t in from_input(data).tasks if t.name == DEVICE)

    assert task.held_min is None and task.candidates() == [900]


def test_a_start_near_the_announced_one_is_recognized_at_once() -> None:
    announced = datetime(2026, 12, 11, 10, 0)
    started = Segment(
        start=announced + timedelta(seconds=54),
        end=announced + timedelta(minutes=9),
        energy_kwh=0.08,
        running=True,
    )

    assert not is_recognized(started, 0.46, 97)  # sans heure annoncée : 0,14 kWh ou 15 min
    assert is_recognized(started, 0.46, 97, announced)
    # Loin de l'heure annoncée, ou un simple réveil de veille : pas reconnu.
    assert not is_recognized(started, 0.46, 97, announced + timedelta(hours=2))
    assert not is_recognized(replace(started, energy_kwh=0.01), 0.46, 97, announced)
    # Une activité finie n'est pas un cycle qui démarre.
    assert not is_recognized(replace(started, running=False), 0.46, 97, announced)
