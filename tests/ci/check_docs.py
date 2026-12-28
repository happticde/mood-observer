"""Check the repository's Markdown links, headings and product tables offline."""

import posixpath
import re
import subprocess
from graphlib import TopologicalSorter
from pathlib import Path
from urllib.parse import unquote, urlsplit


def prose(text):
    fence = None
    for line in text.splitlines():
        marker = line.lstrip()[:3]
        if marker in ("```", "~~~"):
            if fence is None:
                fence = marker
            elif fence == marker:
                fence = None
        elif fence is None:
            yield line


def anchors(lines):
    names = set()
    for line in lines:
        heading = re.match(r"^ {0,3}#{1,6}\s+(.+)", line)
        if heading:
            title = re.sub(r"\[([^]]+)\]\([^)]+\)", r"\1", heading[1])
            slug = re.sub(r"[^\w -]", "", title.strip().lower()).replace(" ", "-")
            name = slug
            suffix = 0
            while name in names:
                suffix += 1
                name = f"{slug}-{suffix}"
            names.add(name)
    return names


def catalog(docs, path, prefix):
    rows = {}
    for line in docs[path]:
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        key = cells[0]
        if key in ("ID", "---"):
            continue
        if not re.fullmatch(prefix + r"-[0-9]{3}", key) or key in rows:
            raise ValueError(f"{path} has an invalid or duplicate ID {key}")
        rows[key] = cells[-1]
    if not rows:
        raise ValueError(f"No IDs found in {path}")
    return rows


def check(docs, tracked):
    docs = {path: list(prose(text)) for path, text in docs.items()}
    decisions = catalog(docs, "docs/product/product-decisions.md", "D")
    features = catalog(docs, "docs/product/feature-catalog.md", "F")
    graph = TopologicalSorter()
    for key, depends in features.items():
        parents = [] if depends == "None" else [s.strip() for s in depends.split(",")]
        for parent in parents:
            if parent not in features:
                raise ValueError(f"feature-catalog.md has an invalid dependency {key} -> {parent}")
        graph.add(key, *parents)
    graph.prepare()  # Raises CycleError even for cycles outside the current milestone.

    headings = {path: anchors(lines) for path, lines in docs.items()}
    targets = tracked | {str(parent) for file in tracked for parent in Path(file).parents}
    for path, lines in docs.items():
        for line in lines:
            for key in re.findall(r"\b[DF]-[0-9]+\b", line):
                if key not in decisions and key not in features:
                    raise ValueError(f"{path} references unknown ID {key}")
            for link in re.findall(r"\]\(\s*([^)\s]+)", line):
                url = urlsplit(link)
                if url.scheme or url.netloc:
                    continue
                target = path
                if url.path:
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), unquote(url.path)))
                if target not in targets:
                    raise ValueError(f"{path} links to missing path {link}")
                if url.fragment and unquote(url.fragment) not in headings.get(target, set()):
                    raise ValueError(f"{path} links to missing heading {link}")


if __name__ == "__main__":
    files = subprocess.check_output(["git", "ls-files", "-z", "--", ":(exclude,glob)**/.env*"])
    tracked = set(files.decode().rstrip("\0").split("\0"))
    docs = {path: Path(path).read_text(encoding="utf-8") for path in tracked if path.endswith(".md")}
    try:
        check(docs, tracked)
    except ValueError as error:
        raise SystemExit(str(error))
    print(f"Checked links, anchors, IDs and dependencies across {len(docs)} Markdown files.")
