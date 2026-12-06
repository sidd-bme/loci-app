# PyInstaller requires the hook-<import-name>.py filename convention.
"""Load the same Segment Anything source files verified by the numerical runner."""

from PyInstaller.utils.hooks import collect_submodules

module_collection_mode = "py"
hiddenimports = collect_submodules("segment_anything")
