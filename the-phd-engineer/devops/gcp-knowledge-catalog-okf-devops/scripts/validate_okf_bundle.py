#!/usr/bin/env python3
"""Validate an Open Knowledge Format (OKF) bundle for conformance.

Implements the three HARD conformance rules from OKF v0.1 SPEC.md section 9
(GoogleCloudPlatform/knowledge-catalog, okf/SPEC.md) as errors, plus a set of
softer, spec-recommended checks as non-blocking warnings. This script is part
of the gcp-knowledge-catalog-okf-devops skill, not the knowledge-catalog repo
itself -- the upstream repo ships no CI/lint tooling for bundle content as of
2026-07-18 (verified: no .github/ workflows, no CODEOWNERS). See
references/git-workflow-for-knowledge.md in that skill for CI wiring.

Hard rules (cause a non-zero exit):
  1. Every non-reserved .md file has a parseable YAML frontmatter block.
  2. Every frontmatter block has a non-empty `type` field.
  3. Reserved filenames (index.md, log.md) follow their required structure:
     - index.md carries NO frontmatter, except the bundle-root index.md MAY
       have a frontmatter block (spec sec. 11 -- the only place frontmatter
       is permitted in an index.md).
     - log.md date headings ("## ...") MUST be ISO 8601 YYYY-MM-DD.

Soft checks (printed as warnings, never block by default):
  - Missing `title`/`description`/`timestamp` (spec-recommended, and required
    by the reference agent's own stricter internal validator -- see
    references/okf-format-spec.md's "Spec vs. reference-agent" section).
  - Broken internal cross-links (bundle-relative `/x.md` or relative `./x.md`
    links whose target file/directory does not exist). Per spec sec. 5.3 and
    9, a broken link is explicitly NOT grounds to reject a bundle -- pass
    --strict-links to promote these to errors as a deliberate LOCAL policy
    choice stricter than the spec requires.

Usage:
    python3 validate_okf_bundle.py <bundle_root> [--strict-links] [--quiet] [--json]

Exit codes:
    0 - conformant (warnings may still have been printed)
    1 - at least one hard conformance violation (or a --strict-links break)
    2 - usage error (bad path, etc.)

Dependency: pyyaml (`pip install pyyaml`) -- the same YAML library the
reference agent itself uses for frontmatter parsing.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

try:
    import yaml
except ImportError:  # pragma: no cover
    print("error: pyyaml is required -- pip install pyyaml", file=sys.stderr)
    sys.exit(2)

RESERVED_FILENAMES = {"index.md", "log.md"}
RECOMMENDED_KEYS = ("title", "description", "timestamp")  # spec sec. 4.1
FRONTMATTER_DELIM = "---"
DATE_HEADING_RE = re.compile(r"^##\s+(.*)$")
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LINK_RE = re.compile(r"\[([^\]]*)\]\(([^)\s]+)\)")
EXTERNAL_SCHEMES = {"http", "https", "mailto", "ftp", "tel"}


@dataclass
class Finding:
    path: Path
    level: str  # "error" | "warning"
    rule: str
    message: str

    def format(self, bundle_root: Path) -> str:
        rel = self.path.relative_to(bundle_root) if self.path != bundle_root else Path(".")
        return f"[{self.level.upper():7}] {rel} :: {self.rule}: {self.message}"


@dataclass
class Report:
    bundle_root: Path
    findings: list[Finding] = field(default_factory=list)
    concepts_checked: int = 0
    indexes_checked: int = 0
    logs_checked: int = 0

    def error(self, path: Path, rule: str, message: str) -> None:
        self.findings.append(Finding(path, "error", rule, message))

    def warn(self, path: Path, rule: str, message: str) -> None:
        self.findings.append(Finding(path, "warning", rule, message))

    @property
    def errors(self) -> list[Finding]:
        return [f for f in self.findings if f.level == "error"]

    @property
    def warnings(self) -> list[Finding]:
        return [f for f in self.findings if f.level == "warning"]


def split_frontmatter(text: str) -> tuple[str | None, dict | None, str, str | None]:
    """Return (raw_frontmatter_text, parsed_dict_or_None, body, parse_error_or_None).

    raw_frontmatter_text is None if there's no frontmatter block at all.
    Mirrors reference_agent.bundle.document.OKFDocument.parse's own logic
    (okf/src/reference_agent/bundle/document.py) so this validator agrees
    with what the reference agent itself would accept.
    """
    lines = text.splitlines()
    if not lines or lines[0].strip() != FRONTMATTER_DELIM:
        return None, None, text, None

    end_idx = None
    for i in range(1, len(lines)):
        if lines[i].strip() == FRONTMATTER_DELIM:
            end_idx = i
            break
    if end_idx is None:
        return "", None, text, "Unterminated YAML frontmatter block (no closing '---')"

    fm_text = "\n".join(lines[1:end_idx])
    body = "\n".join(lines[end_idx + 1:]).lstrip("\n")
    try:
        fm = yaml.safe_load(fm_text) or {}
    except yaml.YAMLError as e:
        return fm_text, None, body, f"Invalid YAML in frontmatter: {e}"
    if not isinstance(fm, dict):
        return fm_text, None, body, "Frontmatter must be a YAML mapping, not a list/scalar"
    return fm_text, fm, body, None


def check_concept(path: Path, text: str, report: Report) -> None:
    report.concepts_checked += 1
    fm_text, fm, _body, error = split_frontmatter(text)

    if fm_text is None:
        report.error(path, "sec9-rule1", "missing YAML frontmatter block (file must start with '---')")
        return
    if error is not None:
        report.error(path, "sec9-rule1", error)
        return

    assert fm is not None
    type_value = fm.get("type")
    if not (isinstance(type_value, str) and type_value.strip()):
        report.error(path, "sec9-rule2", "frontmatter 'type' is missing or empty (the one hard-required key)")

    for key in RECOMMENDED_KEYS:
        if not fm.get(key):
            report.warn(
                path,
                "sec4.1-recommended",
                f"missing spec-recommended key '{key}' "
                "(the reference agent's own document.py requires it even though the spec only requires 'type')",
            )


def check_index(path: Path, text: str, bundle_root: Path, report: Report) -> None:
    report.indexes_checked += 1
    fm_text, fm, _body, error = split_frontmatter(text)
    is_root = path.parent == bundle_root

    if fm_text is None:
        return  # no frontmatter -- the common, spec-expected case.

    if not is_root:
        report.error(
            path,
            "sec9-rule3",
            "index.md has a frontmatter block but is not the bundle-root index.md -- "
            "sec. 6 permits frontmatter ONLY in the bundle-root index.md (for okf_version, sec. 11)",
        )
        return

    if error is not None:
        report.error(path, "sec9-rule3", f"bundle-root index.md frontmatter is malformed: {error}")
        return

    assert fm is not None
    extra_keys = set(fm) - {"okf_version"}
    if extra_keys:
        report.warn(
            path,
            "sec11-okf-version",
            f"bundle-root index.md frontmatter has keys beyond 'okf_version': {sorted(extra_keys)} "
            "(spec sec. 11 only anticipates okf_version here; not a hard violation, just unusual)",
        )
    if "okf_version" in fm and not isinstance(fm["okf_version"], str):
        report.warn(path, "sec11-okf-version", "okf_version should be a quoted string, e.g. \"0.1\"")


def check_log(path: Path, text: str, report: Report) -> None:
    report.logs_checked += 1
    for lineno, line in enumerate(text.splitlines(), start=1):
        m = DATE_HEADING_RE.match(line)
        if not m:
            continue
        heading = m.group(1).strip()
        if not ISO_DATE_RE.match(heading):
            report.error(
                path,
                "sec9-rule3",
                f"line {lineno}: log.md date heading '{heading}' is not ISO 8601 YYYY-MM-DD "
                "(spec sec. 7: 'Date headings MUST use ISO 8601 YYYY-MM-DD form')",
            )


def resolve_link_target(bundle_root: Path, source_file: Path, href: str) -> Path | None:
    """Resolve a bundle-internal link to a filesystem path, or None if it's external/unresolvable."""
    href = href.split("#", 1)[0]  # drop fragment
    if not href:
        return None
    parsed = urlparse(href)
    if parsed.scheme in EXTERNAL_SCHEMES or parsed.netloc:
        return None  # external link -- not our concern (citations point outward deliberately)

    if href.startswith("/"):
        target = bundle_root / href.lstrip("/")
    else:
        target = (source_file.parent / href).resolve()
        try:
            target.relative_to(bundle_root.resolve())
        except ValueError:
            return None  # escapes the bundle -- don't flag, likely intentional external-ish reference
    return target


def check_links(path: Path, text: str, bundle_root: Path, strict: bool, report: Report) -> None:
    for match in LINK_RE.finditer(text):
        href = match.group(2)
        target = resolve_link_target(bundle_root, path, href)
        if target is None:
            continue
        exists = target.exists() or (target.suffix == "" and target.with_suffix(".md").exists())
        if not exists:
            level_fn = report.error if strict else report.warn
            level_fn(
                path,
                "sec5.3-broken-link" if not strict else "sec5.3-broken-link-strict",
                f"link target does not exist: {href} "
                + ("(--strict-links: treated as an error)" if strict else "(spec sec. 9: NOT a conformance violation by default, tolerate it)"),
            )


def walk_bundle(bundle_root: Path, strict_links: bool, report: Report) -> None:
    for path in sorted(bundle_root.rglob("*.md")):
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            report.error(path, "encoding", "file is not valid UTF-8 (spec requires UTF-8 markdown)")
            continue

        if path.name == "index.md":
            check_index(path, text, bundle_root, report)
        elif path.name == "log.md":
            check_log(path, text, report)
        else:
            check_concept(path, text, report)

        check_links(path, text, bundle_root, strict_links, report)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("bundle_root", type=Path, help="Path to the bundle root directory.")
    parser.add_argument(
        "--strict-links",
        action="store_true",
        help="Treat broken internal cross-links as errors instead of warnings. "
        "This is a stricter LOCAL policy than the OKF spec requires (sec. 9 says "
        "consumers must tolerate broken links) -- opt in deliberately.",
    )
    parser.add_argument("--quiet", action="store_true", help="Suppress warnings; print only errors and the summary.")
    parser.add_argument("--json", action="store_true", help="Emit a JSON report to stdout instead of text.")
    args = parser.parse_args(argv)

    bundle_root: Path = args.bundle_root
    if not bundle_root.is_dir():
        print(f"error: {bundle_root} is not a directory", file=sys.stderr)
        return 2

    report = Report(bundle_root=bundle_root.resolve())
    walk_bundle(bundle_root.resolve(), args.strict_links, report)

    if args.json:
        payload = {
            "bundle_root": str(report.bundle_root),
            "concepts_checked": report.concepts_checked,
            "indexes_checked": report.indexes_checked,
            "logs_checked": report.logs_checked,
            "errors": [
                {"path": str(f.path.relative_to(report.bundle_root)), "rule": f.rule, "message": f.message}
                for f in report.errors
            ],
            "warnings": [
                {"path": str(f.path.relative_to(report.bundle_root)), "rule": f.rule, "message": f.message}
                for f in report.warnings
            ],
        }
        print(json.dumps(payload, indent=2))
    else:
        for finding in report.findings:
            if finding.level == "warning" and args.quiet:
                continue
            print(finding.format(report.bundle_root))
        print(
            f"\n{report.concepts_checked} concept(s), {report.indexes_checked} index(es), "
            f"{report.logs_checked} log(s) checked -- "
            f"{len(report.errors)} error(s), {len(report.warnings)} warning(s)."
        )

    return 1 if report.errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
