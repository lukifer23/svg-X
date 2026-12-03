#!/usr/bin/env python3
"""Aggregate paired quality comparisons without treating failed SVGs as scores."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import statistics


def read_report(path):
    data = json.loads(path.read_text())
    for row in data["records"]:
        for key in ("model", "svgx"):
            row[key].get("resources", {}).pop("gpu_samples", None)
    return data


def metrics(records):
    pairs = [row for row in records if row["model"]["valid"] and row["svgx"]["valid"]]
    fidelity = Counter()
    error_ratios = []
    for row in pairs:
        model, native = row["model"]["mse"], row["svgx"]["mse"]
        if native > 0:
            error_ratios.append(model / native)
        if math.isclose(model, native, rel_tol=1e-6, abs_tol=1e-9):
            fidelity["tie"] += 1
        else:
            fidelity["model" if model < native else "svgx"] += 1
    results = {}
    for key in ("model", "svgx"):
        valid = [row for row in records if row[key]["valid"]]
        elapsed = [
            row[key]["resources"]["elapsed_seconds"]
            + (row.get("model_preprocess_seconds", 0) if key == "model" else 0)
            for row in pairs
        ]
        results[key] = {
            "valid": len(valid),
            "lower_paired_rgb_mse": fidelity[key],
            "median_paired_elapsed_seconds": statistics.median(elapsed) if elapsed else None,
        }
    return {
        "cases": len(records), "valid_pairs": len(pairs), **results, "fidelity_ties": fidelity["tie"],
        "model_smaller_on_valid_pairs": sum(row["model"]["bytes"] < row["svgx"]["bytes"] for row in pairs),
        "median_paired_model_to_svgx_rgb_mse_ratio": statistics.median(error_ratios) if error_ratios else None,
        "median_paired_model_to_svgx_size_ratio": (
            statistics.median(row["model"]["bytes"] / row["svgx"]["bytes"] for row in pairs) if pairs else None
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("main_report", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--curves", type=Path)
    parser.add_argument("--greedy", type=Path)
    args = parser.parse_args()
    main_report = read_report(args.main_report)
    rows = main_report["records"]
    report = {
        "summary": metrics(rows),
        "categories": {category: metrics([r for r in rows if r["category"] == category])
                       for category in dict.fromkeys(r["category"] for r in rows)},
        "main": main_report,
    }
    if args.curves:
        curves = read_report(args.curves)
        report["native_curves"] = {"summary": metrics(curves["records"]), **curves}
    if args.greedy:
        greedy = read_report(args.greedy)
        dry = {r["id"]: r["model"] for r in rows}
        report["decoding_controls"] = [
            {"id": row["id"], "greedy": row["model"], "dry": dry[row["id"]]}
            for row in greedy["records"]
        ]
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report["summary"], indent=2))


if __name__ == "__main__":
    main()
