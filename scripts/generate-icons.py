"""Generate crisp antialiased PNG icons (16, 48, 128) for Yabl1ch Masker."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "icons"
SIZE = 512


def draw_master_icon() -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    # 1. Outer dark obsidian rounded squircle
    base = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(base)
    pad = 22
    radius = 114
    bdraw.rounded_rectangle(
        [pad, pad, SIZE - pad, SIZE - pad],
        radius=radius,
        fill=(8, 22, 16, 255),
        outline=(74, 222, 128, 175),
        width=14,
    )
    img = Image.alpha_composite(img, base)

    # 2. Subtle inner radial glow
    glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    for r, alpha in [(185, 16), (135, 22), (88, 26)]:
        gdraw.ellipse(
            [SIZE // 2 - r, SIZE // 2 - r - 12, SIZE // 2 + r, SIZE // 2 + r - 12],
            fill=(74, 222, 128, alpha),
        )
    img = Image.alpha_composite(img, glow)

    # 3. Shield translucent fill (composited properly)
    shield_pts = [
        (256, 86),
        (394, 138),
        (394, 248),
        (376, 318),
        (338, 372),
        (256, 426),
        (174, 372),
        (136, 318),
        (118, 248),
        (118, 138),
    ]
    shield_fill = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shield_fill)
    sdraw.polygon(shield_pts, fill=(74, 222, 128, 32))
    img = Image.alpha_composite(img, shield_fill)

    # 4. Shield crisp outline + rounded joints
    outline_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(outline_layer)
    odraw.line(shield_pts + [shield_pts[0]], fill=(74, 222, 128, 255), width=24, joint="curve")
    for px, py in shield_pts:
        odraw.ellipse([px - 11, py - 11, px + 11, py + 11], fill=(74, 222, 128, 255))
    img = Image.alpha_composite(img, outline_layer)

    # 5. Eye outline & emerald pupil
    eye_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    edraw = ImageDraw.Draw(eye_layer)
    eye_upper = [(170, 254), (206, 212), (256, 198), (306, 212), (342, 254)]
    eye_lower = [(342, 254), (306, 296), (256, 310), (206, 296), (170, 254)]
    edraw.line(eye_upper, fill=(236, 253, 245, 255), width=22, joint="curve")
    edraw.line(eye_lower, fill=(236, 253, 245, 255), width=22, joint="curve")
    for px, py in [(170, 254), (342, 254)]:
        edraw.ellipse([px - 10, py - 10, px + 10, py + 10], fill=(236, 253, 245, 255))

    pr = 28
    edraw.ellipse([256 - pr, 254 - pr, 256 + pr, 254 + pr], fill=(74, 222, 128, 255))

    # 6. Diagonal privacy slash with dark cut-through border
    edraw.line([(166, 342), (346, 166)], fill=(10, 26, 19, 255), width=46)
    edraw.line([(174, 334), (338, 174)], fill=(74, 222, 128, 255), width=24)
    for cx, cy in [(174, 334), (338, 174)]:
        edraw.ellipse([cx - 12, cy - 12, cx + 12, cy + 12], fill=(74, 222, 128, 255))

    img = Image.alpha_composite(img, eye_layer)
    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    master = draw_master_icon()
    for px in (16, 48, 128):
        resized = master.resize((px, px), Image.Resampling.LANCZOS)
        out_path = OUT_DIR / f"icon{px}.png"
        resized.save(out_path, format="PNG", optimize=True)
        print(f"Generated {out_path} ({px}x{px})")


if __name__ == "__main__":
    main()
