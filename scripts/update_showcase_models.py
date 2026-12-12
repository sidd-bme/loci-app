"""Refresh the static Model Zoo directory from a Loci checkout with a model guide.

Run python3 scripts/update_showcase_models.py --source <checkout>. Review the
new entries, example rights and output in git before publishing the site.
"""

import argparse
import html
import json
import re
import shutil
from pathlib import Path
from urllib.parse import quote, urlsplit

SITE = Path(__file__).resolve().parents[1] / "site"
TASKS = {
    "segment": "Segmentation",
    "virtual-stain": "Virtual staining",
    "restore": "Restoration",
    "track": "Tracking",
    "detect": "Point detection",
}
ROUTES = {"local": "Run in Loci", "external": "Import results"}
# Desktop release instructions differ from the source-environment requirements.
MAC_BETA_RUNTIME = {
    "cellpose-sam-v2": (
        "The Mac beta includes Cellpose 4.2.1.1. Select Cellpose-SAM v2 in "
        "Segment & measure, then download or import its verified cpsam_v2 checkpoint (1.23 GB)."
    ),
    "bioimageio-nuclei-boundary-onnx": (
        "The Mac beta includes the ONNX CPU runtime. Choose Install from catalog "
        "in Use a model, or import the supported model package from disk."
    ),
    "mindgrab": (
        "Choose the official brainchop-1.1.3-macos-arm64.tar.gz runtime archive. "
        "The Mac beta requires Apple silicon and macOS 14 or later."
    ),
}
# These registered images already ship with the interactive model comparison.
SHARED_IMAGES = {"cellpose-sam-v2", "puma-tissue-cpu", "stardist-2d-versatile-fluo"}


def words(value):
    return html.escape(
        value.replace(" · ", ", ").replace(" — ", ", ").replace("—", ", ")
    )


def link(url, label):
    if urlsplit(url).scheme != "https":
        raise ValueError(f"Expected a publisher HTTPS link for {label}")
    return f'<a href="{html.escape(url, quote=True)}">{words(label)}</a>'


def replace_section(path, section, lines):
    text = path.read_text(encoding="utf-8")
    start, end = (f"<!-- {section}:{edge} -->" for edge in ("start", "end"))
    before, body = text.split(start)
    _, after = body.split(end)
    path.write_text(
        before + start + "\n" + "\n".join(lines) + "\n" + end + after, encoding="utf-8"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SITE.parent)
    args = parser.parse_args()
    guide = args.source / "engine/src/loci_engine/model_guide.json"
    if not guide.is_file():
        parser.error("Choose a Loci checkout containing model_guide.json with --source.")
    entries = json.loads(guide.read_text(encoding="utf-8"))
    examples = args.source / "desktop/src/renderer/model-zoo/examples"
    target = SITE / "media/model-directory"
    target.mkdir(exist_ok=True)
    cards, credits = [], []
    ids = set()
    for profile in entries:
        key = profile["id"]
        if not re.fullmatch(r"[a-z0-9-]+", key) or key in ids:
            raise ValueError(f"Invalid or duplicate model ID: {key}")
        ids.add(key)
        folder = examples / key
        credit = json.loads((folder / "credit.json").read_text())
        if credit["modelId"] != key:
            raise ValueError(f"Mismatched example for {key}")
        if key in SHARED_IMAGES:
            image = f"media/models/{key}/overlay.webp"
            if not (SITE / image).is_file():
                raise FileNotFoundError(image)
        else:
            image = f"media/model-directory/{key}.webp"
            shutil.copyfile(folder / "thumbnail.webp", SITE / image)
        task = TASKS[profile["task"]]
        mode = profile["execution"]
        route = ROUTES[mode]
        name = words(profile["name"])
        subject = words(credit["subject"])
        image_kind = (
            "Specimen reference" if credit["kind"] == "input-only" else "Example output"
        )
        details = []
        for title, field in [
            ("Input to Loci", "input"),
            ("Open in Loci", "workspace"),
            ("Runtime", "runtime_requirement"),
            ("Weights", "weights_license"),
        ]:
            value = profile[field]
            if field == "runtime_requirement":
                value = MAC_BETA_RUNTIME.get(key, value)
            details.append(f"<dt>{title}</dt><dd>{words(value)}</dd>")
        paper = link(
            "https://doi.org/" + quote(profile["publication"], safe="/._-()"),
            "Method publication",
        )
        cards.append(f'''      <article class="model-entry" id="{key}" data-task="{task}" data-route="{mode}">
        <div class="model-summary">
          <figure><img src="{image}" alt="{subject}" loading="lazy" decoding="async"><figcaption>{image_kind}</figcaption></figure>
          <div><p class="model-task">{task}</p><h2>{name}</h2><p>{words(profile["output_summary"])}</p><p class="execution">{route}</p></div>
        </div>
        <details><summary>Model details<span class="visually-hidden"> for {name}</span></summary>
          <dl>{"".join(details)}</dl><p>{paper} ({words(profile["publication_status"])}). <a href="media/credits.html#model-{key}">Example credit</a>.</p>
        </details>
      </article>''')
        extras = [
            f"<p>{words(credit[k])}</p>"
            for k in (
                "modelLicense",
                "packageNotice",
                "packageLicenseTerms",
                "licenseText",
                "licenseNotice",
            )
            if credit.get(k)
        ]
        if (folder / "LICENSE.txt").is_file():
            notice = f"{key}-LICENSE.txt"
            shutil.copyfile(folder / "LICENSE.txt", SITE / "media/notices" / notice)
            extras.append(
                f'<p><a href="notices/{notice}">Publisher’s full licence and attribution</a></p>'
            )
        if key == "spotiflow-fluo-live":
            extras.append(
                '<p><a href="notices/spotiflow-dataset.txt">Dataset attribution and BSD terms</a></p>'
            )
        credits.append(f"""<article id="model-{key}"><h3>{name}</h3>
<p>{words(credit["attribution"])}</p><p>{link(credit["sourceUrl"], "Image source")}. {link(credit["licenseUrl"], credit["imageLicense"])}.</p>
{"".join(extras)}</article>""")
    replace_section(SITE / "models.html", "catalog", cards)
    replace_section(SITE / "media/credits.html", "model-credits", credits)


if __name__ == "__main__":
    main()
