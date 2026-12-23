"""FAR and FRR per threshold on volunteers' photos, to choose FACE_THRESHOLD.

photos/<person>/*.jpg|png, one folder per person. Prints numbers only; delete the photos after the test.
"""
import sys
from itertools import combinations
from pathlib import Path

import cv2
import numpy as np

import main


def rates(same: np.ndarray, different: np.ndarray, threshold: float) -> tuple[float, float]:
    """FAR: different people accepted. FRR: the same person refused."""
    return float(np.mean(different >= threshold)), float(np.mean(same < threshold))


def run(folder: Path):
    engine = main.Engine()
    people, embeddings, skipped = [], [], 0
    for path in sorted(p for p in folder.glob("*/*") if p.suffix.lower() in {".jpg", ".jpeg", ".png"}):
        pixels = cv2.imread(str(path))
        try:
            if pixels is None:
                raise main.FaceError("INVALID_IMAGE")
            embeddings.append(engine.embed(pixels))
            people.append(path.parent.name)
        except main.FaceError as error:
            skipped += 1
            print(f"skipped {path.relative_to(folder)}: {error}")
    pairs = [(people[a] == people[b], float(np.dot(embeddings[a], embeddings[b])))
             for a, b in combinations(range(len(people)), 2)]
    same = np.array([score for is_same, score in pairs if is_same])
    different = np.array([score for is_same, score in pairs if not is_same])
    if not len(same) or not len(different):
        sys.exit("Need at least two people, one of them with two photos")
    print(f"{len(set(people))} people, {len(same)} same-person pairs, {len(different)} different pairs, {skipped} skipped")
    print("threshold    FAR      FRR")
    for threshold in np.arange(0.20, 0.71, 0.05):
        far, frr = rates(same, different, threshold)
        print(f"{threshold:9.2f} {far:7.2%} {frr:8.2%}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python evaluate.py <photos folder>")
    run(Path(sys.argv[1]))
