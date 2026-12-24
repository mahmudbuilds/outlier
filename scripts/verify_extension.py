"""Verify Outlier Chrome extension manifest, referenced files, PNG headers, and basic invariants."""

import json
import os
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def check_file(rel_path: str) -> str:
    full = os.path.join(ROOT, rel_path.replace("/", os.sep))
    if not os.path.isfile(full):
        raise AssertionError(f"Missing referenced file: {rel_path}")
    return full


def check_png(rel_path: str, expected_size: int) -> None:
    full = check_file(rel_path)
    with open(full, "rb") as f:
        header = f.read(24)
    if header[:8] != b"\x89PNG\r\n\x1a\n":
        raise AssertionError(f"Invalid PNG signature in {rel_path}")
    width, height = struct.unpack(">II", header[16:24])
    if width != expected_size or height != expected_size:
        raise AssertionError(f"{rel_path} dimensions {width}x{height} != {expected_size}x{expected_size}")


def main() -> int:
    manifest_path = check_file("manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    assert manifest["manifest_version"] == 3, "manifest_version must be 3"
    assert manifest["name"] == "Outlier", "Extension name should be Outlier"

    for size_str, icon_path in manifest["icons"].items():
        check_png(icon_path, int(size_str))

    check_file(manifest["action"]["default_popup"])
    check_file(manifest["background"]["service_worker"])

    for cs in manifest["content_scripts"]:
        for css_path in cs.get("css", []):
            check_file(css_path)
        for js_path in cs.get("js", []):
            check_file(js_path)

    # Verify popup.html referenced scripts and styles exist
    popup_html_path = check_file(manifest["action"]["default_popup"])
    popup_dir = os.path.dirname(popup_html_path)
    with open(popup_html_path, "r", encoding="utf-8") as f:
        html = f.read()

    for expected_ref in (
        "popup.css",
        "../shared/defaults.js",
        "../shared/parser.js",
        "../shared/storage.js",
        "vault-panel.js",
        "popup.js",
    ):
        assert expected_ref in html, f"popup.html missing reference: {expected_ref}"
        resolved = os.path.normpath(os.path.join(popup_dir, expected_ref))
        assert os.path.isfile(resolved), f"Broken popup.html reference: {expected_ref}"

    print("All Outlier manifest, asset, icon, and script integrity checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
