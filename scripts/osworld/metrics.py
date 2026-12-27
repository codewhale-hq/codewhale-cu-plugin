"""Load pinned OSWorld evaluators without importing the rest of its VM stack."""
import ast
import contextlib
import io
import logging
import re
from functools import lru_cache
from typing import Dict, List

from .stage import source


@lru_cache(maxsize=1)
def metrics():
    from docx import Document
    from docx.oxml.ns import qn
    from docx.text.run import Run

    loaded = {}
    root = "desktop_env/evaluators/"
    for filename, functions in {
        "docs": {"compare_docx_files", "compare_subscript_contains", "check_italic_font_size_14",
                 "compare_docx_tables"},
        "table": {"compare_table", "_parse_sheet_idx", "_load_sheet", "_safe_read_file",
                  "_stored_numeric_cells", "_preserved_cell_value", "_preserve_cells",
                  "_normalize_sheet_data_value", "_sheet_data_equal", "_compare_workbooks"},
        "vlc": {"_vlcrc_active_value", "check_qt_bgcone"},
        "general": {"exact_match", "check_include_exclude"},
        "chrome": {"compare_pdf_form_fields"},
        "slides": {"compare_pptx_files", "check_auto_saving_time"},
    }.items():
        path = root + f"metrics/{filename}.py"
        parsed = ast.parse(source(path), filename=path)
        scope = dict(logger=logging.getLogger("osworld." + filename), re=re, Dict=Dict,
                     List=List, Document=Document, qn=qn, Run=Run)
        if filename == "chrome":
            # This independent section includes its own imports, constants and PDF helpers.
            start = next(i for i, node in enumerate(parsed.body)
                         if isinstance(node, ast.Import) and node.names[0].asname == "_re_pff")
            parsed.body = parsed.body[start:]
        elif filename == "table":
            # The pinned rules require sheet_data and preserve_cells only.
            parsed.body = [n for n in parsed.body if (
                isinstance(n, ast.Import) or
                isinstance(n, ast.ImportFrom) and n.module not in {
                    "rapidfuzz", "desktop_env.evaluators.metrics.utils"} or
                isinstance(n, ast.Assign) and any(getattr(t, "id", None) in {
                    "logger", "BOOK", "SHEET"} for t in n.targets) or
                isinstance(n, ast.FunctionDef) and n.name in functions)]
        elif filename == "slides":
            # Load the same color helper without importing the desktop_env package.
            helper = ast.parse(source(root + "color_utils.py"))
            parsed.body = helper.body + [
                n for n in parsed.body if not (isinstance(n, ast.ImportFrom)
                                                and n.module == "desktop_env.evaluators.color_utils")]
        else:
            parsed.body = [n for n in parsed.body if isinstance(n, ast.FunctionDef)
                           and n.name in functions]
        exec(compile(parsed, path, "exec"), scope)
        loaded.update({name: scope[name] for name in functions})
    return loaded


def evaluate(name, result, expected, options):
    # Some upstream functions print file contents or verbose reference comparisons.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return float(metrics()[name](result, expected, **options))


def aggregate(scores, conjunction):
    # The upstream AND path returns zero on the first zero and otherwise averages.
    # Evaluate every member here to preserve individual diagnostics.
    if conjunction == "or":
        return max(scores)
    if conjunction == "and":
        return 0.0 if 0 in scores else sum(scores) / len(scores)
    raise ValueError(f"Unknown metric conjunction {conjunction}")
