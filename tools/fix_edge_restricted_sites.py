# -*- coding: utf-8 -*-
"""Remove a site from Microsoft Edge's per-site extension restriction list.

Edge stores it in: Default/Preferences -> extensions.user_permissions.restricted_sites
While a site is in that list, ALL extensions (Tampermonkey included) are blocked on it.

Usage:
    python fix_edge_restricted_sites.py                 # remove https://mooc1.chaoxing.com (default)
    python fix_edge_restricted_sites.py --site example.com
    python fix_edge_restricted_sites.py --list          # only print current restricted sites

IMPORTANT: fully quit Edge before running (otherwise Edge overwrites the file on exit).
A backup of Preferences is written next to the script (or into --backup-dir).
"""
import argparse
import io
import json
import os
import shutil
import sys
import time


def default_prefs_path():
    local = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(local, "Microsoft", "Edge", "User Data", "Default", "Preferences")


def load_json(path):
    with io.open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def get_restricted(prefs):
    return prefs.get("extensions", {}).get("user_permissions", {}).get("restricted_sites") or []


def main():
    ap = argparse.ArgumentParser(description="Remove a site from Edge extension restricted_sites")
    ap.add_argument("--site", default="mooc1.chaoxing.com", help="host or origin to remove (default: mooc1.chaoxing.com)")
    ap.add_argument("--prefs", default=None, help="path to Edge Preferences (default: auto)")
    ap.add_argument("--list", action="store_true", help="just list current restricted sites and exit")
    ap.add_argument("--backup-dir", default=None, help="where to put the Preferences backup")
    args = ap.parse_args()

    prefs_path = args.prefs or default_prefs_path()
    if not os.path.exists(prefs_path):
        print("Preferences not found:", prefs_path)
        return 1

    prefs = load_json(prefs_path)
    restricted = get_restricted(prefs)
    print("Preferences:", prefs_path)
    print("restricted_sites:", json.dumps(restricted, ensure_ascii=False))
    if args.list:
        return 0

    needle = args.site.lower().replace("https://", "").replace("http://", "").strip("/")
    kept = [s for s in restricted if needle not in str(s).lower()]
    if len(kept) == len(restricted):
        print("No entry matching %r, nothing to change." % args.site)
        return 0

    backup_dir = args.backup_dir or os.path.dirname(os.path.abspath(__file__))
    backup = os.path.join(backup_dir, "Preferences.bak_%s" % time.strftime("%Y%m%d_%H%M%S"))
    shutil.copy2(prefs_path, backup)
    print("backup ->", backup)

    prefs["extensions"]["user_permissions"]["restricted_sites"] = kept
    with io.open(prefs_path, "w", encoding="utf-8", newline="") as f:
        json.dump(prefs, f, ensure_ascii=False, separators=(",", ":"))

    check = load_json(prefs_path)
    print("restricted_sites now:", json.dumps(get_restricted(check), ensure_ascii=False))
    print("Done. Re-open Edge and refresh the page.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
