"""⑦ Post: colored bloom from the HDR image, then a hue-preserving tone map."""
import numpy as np
from PIL import Image, ImageFilter


def finish(img, bloom):
    h, w, _ = img.shape
    small = img[:h // 4 * 4, :w // 4 * 4].reshape(h // 4, 4, w // 4, 4, 3).mean((1, 3))
    src = Image.fromarray((np.clip((small - 0.3) / 2, 0, 1) * 255).astype(np.uint8))
    for radius, weight in bloom:
        b = src.filter(ImageFilter.GaussianBlur(radius)).resize((w, h), Image.BILINEAR)
        img = img + weight * np.asarray(b, np.float32) / 255
    # Scale each pixel by its brightest channel: overflow stays colored instead of turning white.
    img = img / np.maximum(img.max(-1, keepdims=True), 1)
    return (img * 255).astype(np.uint8)
