#!/usr/bin/env python3
"""Objectifs des filleuls en attente de validation (update.objectifs_en_attente), sans réseau.

Le parrain voit dans les actions de la semaine « Valider les objectifs de mes filleuls » quand un
filleul direct a déclaré des objectifs que personne n'a encore validés (27/10/2026). Les statuts sont
ceux du réseau : VALIDÉ, EN ATTENTE, REFUSÉ. Un membre dont la lecture échoue ne doit pas être compté
« zéro » : il est absent du résultat et garde la valeur du passage précédent.

    python tests/objectifs_attente.py
"""
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RACINE))
import update                                          # noqa: E402

essais, echecs = 0, []


def verifie(nom, condition, detail=""):
    global essais
    essais += 1
    if not condition:
        echecs.append(f"{nom}{' — ' + detail if detail else ''}")


DECLARES = {
    1: [{"status": "VALIDÉ"}, {"status": "EN ATTENTE"}, {"status": "En attente de validation"}, {"status": "REFUSÉ"}],
    2: [{"status": "VALIDÉ"}],
    3: [],
    # 12/12/2026 : qualifications PMR, repérées par l'intitulé de l'objectif
    5: [{"status": "VALIDÉ", "validatedAt": "2025-04-26T10:00:00+00:00", "goal": {"id": 36}},
        {"status": "EN ATTENTE", "goal": {"id": 91}},
        {"status": "VALIDÉ", "goal": {"id": 96}}],
    6: [{"status": "EN ATTENTE", "goal": {"id": 36}}, {"status": "REFUSÉ", "goal": {"id": 81}}],
}
CATALOGUE = [
    {"id": 36, "description": "Avoir la qualification de Manager, au sens du PMR Stellium"},
    {"id": 81, "description": "Avoir la qualification de Manager Galaxie au sens du PMR Stellium => Pour accéder au niveau supérieur"},
    {"id": 91, "description": "Avoir la qualification de Galaxie, au sens du PMR Stellium"},
    {"id": 96, "description": "Avoir 1 lignée Active (Qualification Manager dans l'année ou 500K€ Acté)"},
]


def faux_pages(api, endpoint, params):
    assert endpoint == "goal_finisheds"
    uid = params["user"]
    if uid == 4:
        raise RuntimeError("API en panne pour ce membre")
    return DECLARES[uid]


update._pages = faux_pages
update.goals_catalogue = lambda api: CATALOGUE
r = update.objectifs_en_attente("https://api.test", [1, 2, 3, 4, 5, 6])
n = {k: v[0] for k, v in r.items()}
verifie("deux objectifs en attente pour le membre 1", n.get(1) == 2, str(r))
verifie("validés et refusés ne comptent pas", n.get(2) == 0, str(r))
verifie("aucun objectif déclaré", n.get(3) == 0, str(r))
verifie("lecture en échec : absent, pas zéro", 4 not in r, str(r))
verifie("manager PMR validé avec sa date", r[5][1].get("m") == ["ok", update._jour("2025-04-26T10:00:00+00:00")], str(r[5]))
verifie("galaxie déclarée = en attente", r[5][1].get("g", [None])[0] == "att", str(r[5]))
verifie("« 1 lignée active (Qualification Manager…) » n'est pas une qualification", len(r[5][1]) == 2, str(r[5]))
verifie("manager en attente ; galaxie refusée ignorée", r[6][1] == {"m": ["att", update._jour(None)]}, str(r[6]))
verifie("aucune qualification : dict vide", r[1][1] == {}, str(r[1]))

if echecs:
    print(f"objectifs en attente : {len(echecs)} échec(s) sur {essais}")
    for e in echecs:
        print("  ✘ " + e)
    sys.exit(1)
print(f"objectifs en attente : {essais} vérifications vertes")
