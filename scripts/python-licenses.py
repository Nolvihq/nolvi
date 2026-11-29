"""Inventaire des distributions Python installées, en JSON sur la sortie standard.

Bibliothèque standard uniquement (importlib.metadata) : aucun paquet à installer, aucun réseau, aucun import des
paquets inventoriés. Il se lance dans l'image Factur-X pour lister exactement ce qui y est livré :

    docker run --rm -i --entrypoint /app/.venv/bin/python <image> -I - < scripts/python-licenses.py

Chaque entrée : name, version, license_expression (PEP 639), license (première ligne du champ License, 200 caractères
au plus), classifiers (ceux qui commencent par "License ::"), url (page d'accueil ou première URL du projet).
"""

import json
import sys
from importlib.metadata import distributions

LICENSE_MAX_LENGTH = 200
# Libellés d'URL de projet préférés pour la page d'accueil (sinon : la première URL, souvent un journal des changements).
PREFERRED_URL_LABELS = ("homepage", "home", "source", "source code", "repository", "code")


def first_url(metadata):
    home_page = metadata.get("Home-page")
    if home_page:
        return home_page
    urls = {}
    for entry in metadata.get_all("Project-URL") or []:
        label, _, url = entry.partition(",")
        if url.strip():
            urls.setdefault(label.strip().lower(), url.strip())
    for label in PREFERRED_URL_LABELS:
        if label in urls:
            return urls[label]
    return next(iter(urls.values()), "")


def describe(dist):
    metadata = dist.metadata
    license_field = (metadata.get("License") or "").strip().splitlines()
    return {
        "name": metadata.get("Name") or dist.name,
        "version": dist.version,
        "license_expression": (metadata.get("License-Expression") or "").strip(),
        "license": license_field[0][:LICENSE_MAX_LENGTH] if license_field else "",
        "classifiers": [c for c in (metadata.get_all("Classifier") or []) if c.startswith("License ::")],
        "url": first_url(metadata),
    }


def main():
    by_name = {}
    for dist in distributions():
        entry = describe(dist)
        by_name.setdefault(entry["name"].lower(), entry)
    inventory = [by_name[key] for key in sorted(by_name)]
    json.dump(inventory, sys.stdout, indent=1, ensure_ascii=True)
    sys.stdout.write("\n")


main()
