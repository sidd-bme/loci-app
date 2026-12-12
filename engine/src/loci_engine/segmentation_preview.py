"""Render registered previews from the exact masks produced by native segmentation."""

import numpy as np

from .render import _display_float, png_data_url, render_overlay_rgb


def label_preview(request, geometry, receipt, raw, layers):
    """Use a single section for display while retaining the complete inference request."""
    index = raw.shape[0] // 2 if raw.ndim == 3 else None
    plane = raw if index is None else raw[index]
    display = _display_float(plane)
    views = []
    for name, labels in layers.items():
        if labels.shape != raw.shape or labels.dtype != np.uint32:
            raise ValueError("Preview labels differ from the native image grid")
        selected = labels if index is None else labels[index]
        views.append(
            {
                "name": name,
                "objects_on_plane": int(np.count_nonzero(np.unique(selected))),
                "overlay": png_data_url(render_overlay_rgb(display, selected, max_edge=512)),
            }
        )
    return {
        "request": request,
        "geometry": geometry.to_dict(),
        "receipt": receipt,
        "source_z": request["selection"]["z"] + (index or 0),
        "layers": views,
    }
