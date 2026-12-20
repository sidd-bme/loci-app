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
# Release compatibility map for Mac beta 3 (build 96): 15 profiles, 11 local, 4 external.
BETA3_ABSENT = {"livecell-phase-contrast", "mouse-embryo-live-3d"}
BETA3_EXTERNAL = {
    "mesmer-multiplex-tissue",
    "n2v2-sem",
    "care-planaria-3d",
    "organoidtracker-2",
}
# Desktop release runtime summaries when source-environment strings are too developer-specific.
DESKTOP_RUNTIME = {
    "cellpose-sam-v2": (
        "Windows and Mac releases include Cellpose 4.2.1.1 (CPU, plus optional NVIDIA CUDA on Windows x64). "
        "Download or import the verified cpsam_v2 checkpoint (1.23 GB) on first run."
    ),
    "bioimageio-nuclei-boundary-onnx": (
        "Includes the bounded ONNX CPU runtime. Choose Install from catalog "
        "in Use a model, or import a compatible model package from disk."
    ),
    "mindgrab": (
        "Requires the official brainchop-1.1.3 runtime archive for your platform."
    ),
}
# Short descriptions for browsing. Keep the model guide's exact output and licence below.
MODEL_USES = {
    "cellpose-sam-v2": "Outline individual cells and measure the signal in each selected channel.",
    "micro-sam-vit-b-lm": "Mark an object with a prompt and inspect the outline the model suggests.",
    "stardist-2d-versatile-fluo": "Find nuclei in a fluorescence image and measure the area and intensity of each one.",
    "bioimageio-nuclei-boundary-onnx": "Preview likely nuclear boundaries before accepting the masks for measurement.",
    "puma-tissue-cpu": "Identify regions of epidermis on an H&E slide and review all six predicted tissue classes.",
    "livecell-phase-contrast": "Separate individual cells in phase contrast images and inspect their boundaries.",
    "mouse-embryo-live-3d": "Explore predicted cell boundaries through the depth of a mouse embryo image.",
    "plantseg-ovules-ds1x": "Outline plant cells in 3D and measure their volume and intensity.",
    "instanseg-fluorescence": "Compare nuclear and whole-cell measurements on the same fluorescence image.",
    "mesmer-multiplex-tissue": "Outline nuclei or whole cells in a multiplex tissue image.",
    "dynacell-ipsc-nucleus": "Compare a predicted nuclear stain with the original 3D phase image.",
    "care-planaria-3d": "Compare a restored low-light image with the original stack and inspect the model’s uncertainty estimate.",
    "organoidtracker-2": "Locate nuclei in 3D. Import a tracking file to review movement and cell divisions over time.",
    "mindgrab": "Inspect a brain mask on an MRI scan and measure the volume it encloses.",
    "stardist-tapenade-3d": "Identify individual nuclei across slices and measure the signal within each one.",
    "n2v2-sem": "Compare a denoised scanning electron micrograph with the original image.",
    "spotiflow-fluo-live": "Locate fluorescent spots and inspect the intensity and detection probability of each one.",
}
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


def beta3_route(key, current_mode):
    if key in BETA3_ABSENT:
        return "absent"
    if key in BETA3_EXTERNAL:
        return "external"
    return current_mode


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
        b3_mode = beta3_route(key, mode)
        route = ROUTES[mode]
        route_cls = "execution is-external" if mode == "external" else "execution"
        name = words(profile["name"])
        subject = words(credit["subject"])
        image_kind = (
            "Specimen reference" if credit["kind"] == "input-only" else "Example output"
        )
        details = []
        for title, field in [
            ("Input", "input"),
            ("Output", "output_summary"),
            ("Open in Loci", "workspace"),
            ("Runtime", "runtime_requirement"),
            ("Model weights license", "weights_license"),
        ]:
            value = profile[field]
            if field == "runtime_requirement":
                value = DESKTOP_RUNTIME.get(key, value)
            details.append(f"<dt>{title}</dt><dd>{words(value)}</dd>")
        paper = link(
            "https://doi.org/" + quote(profile["publication"], safe="/._-()"),
            "Method publication",
        )
        cards.append(f'''      <article class="model-entry" id="{key}" data-task="{task}" data-route="{mode}" data-route-beta3="{b3_mode}">
        <div class="model-summary">
          <figure><img src="{image}" alt="{subject}" loading="lazy" decoding="async"><figcaption>{image_kind}</figcaption></figure>
          <div>
            <div class="model-meta-row"><span class="model-task">{task}</span><span class="{route_cls}">{route}</span></div>
            <h2>{name}</h2>
            <p>{words(MODEL_USES.get(key, profile["output_summary"]))}</p>
          </div>
        </div>
        <details><summary>Details and license<span class="visually-hidden"> for {name}</span></summary>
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
