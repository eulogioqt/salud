"""Open Food Facts: buscar un producto por su código de barras (o por el enlace de su página) y traducirlo a nuestro formato."""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request

from .db import NotFound, ValidationError

UA = "Salud/1.0 (+https://salud.eulogioqt.com)"
FIELDS = "code,product_name,product_name_es,generic_name_es,brands,quantity,serving_size,serving_quantity,nutriments,image_front_url,image_url,nutrition_data_per,categories_tags"


def parse_code(q):
    """Código de barras (8–14 cifras) a partir de lo que se escriba: el código, el enlace de Open Food Facts o texto con el código."""
    q = (q or "").strip()
    m = re.search(r"openfoodfacts\.[a-z.]+/(?:[a-z-]+/)?(?:product|producto|produit)/(\d{8,14})", q, re.I)
    if m:
        return m.group(1)
    digits = re.sub(r"[\s-]", "", q)
    if re.fullmatch(r"\d{8,14}", digits):
        return digits
    m = re.search(r"\b(\d{8,14})\b", q)
    if m:
        return m.group(1)
    raise ValidationError("Pon el código de barras (8–14 cifras) o el enlace del producto en Open Food Facts")


def _num(v):
    try:
        return None if v in (None, "") else round(float(v), 2)
    except (TypeError, ValueError):
        return None


_UNIT_WORDS = r"unidad|barrita|barra|lata|botella|bote|botell[ií]n|yogur|tarrina|sobre|bolsita|bolsa|galleta|pieza|brick|vaso|tableta|huevo"


def _qty(txt):
    """«150 g (6 x 25 g)» → (150, 6, 25); «330 ml» → (330, None, None)."""
    t = (txt or "").lower().replace(",", ".")
    m = re.search(r"(\d+)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(g|gr|ml|cl)\b", t)
    n, each = (int(m.group(1)), float(m.group(2)) * (10 if m.group(3) == "cl" else 1)) if m else (None, None)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(kg|g|gr|ml|cl|l)\b", t)
    total = float(m.group(1)) * {"kg": 1000, "l": 1000, "cl": 10}.get(m.group(2), 1) if m else None
    if n and each and (not m or m.start() >= re.search(r"(\d+)\s*[x×*]", t).start()):
        total = n * each  # «6 x 25 g» sin total delante
    return total, n, each


# Raciones que vienen en inglés en Open Food Facts («Package (500 g)», «1 serving», «2 cookies»)
_EN_ES = [(r"packages?|packs?|bags?", "paquete"), (r"servings?|portions?", "ración"), (r"pieces?|units?|pcs", "unidad"), (r"bars?", "barrita"),
          (r"cans?", "lata"), (r"bottles?", "botella"), (r"cups?|glass(es)?", "vaso"), (r"slices?", "rebanada"), (r"cookies?|biscuits?", "galleta"),
          (r"tablespoons?|tbsp", "cucharada"), (r"teaspoons?|tsp", "cucharadita"), (r"sachets?", "sobre"), (r"pots?|tubs?", "tarrina")]


def _es_label(ss):
    t = ss.strip()
    plural = lambda w: w[:-2] + "ones" if w.endswith("ón") else w + ("es" if w.endswith("d") else "s")
    for rx, es in _EN_ES:
        t = re.sub(r"\b(%s)\b" % rx, lambda m, es=es: plural(es) if m.group(0).lower().endswith("s") and m.group(0).lower() not in ("glass", "pcs") else es, t, flags=re.I)
    if t and not re.match(r"^\d", t):
        t = "1 " + t[0].lower() + t[1:]
    return t


def _serving(p, unit):
    """La ración de Open Food Facts con un nombre que diga qué es.
    - Caja de varias unidades («6 x 25 g») o ración = el envase entero (una lata de 330 ml): «1 unidad (25 g)» y por unidad.
    - Si ya trae nombre («1 barrita (23 g)», «2 galletas (25 g)»), se respeta; si es de una pieza, va por unidad.
    - Un peso a secas sin más («30 g» de cereales, «100 ml» de leche): no se añade (no aporta nada frente a los gramos).
    - La ración que es el envase entero: «1 paquete (300 g)» o «1 envase (330 ml)»; solo la bebida pequeña (≤ 500 ml) va por
      unidad: un paquete de comida se apunta por defecto en gramos.
    - Lo que viene en inglés («Package», «1 serving») se traduce."""
    sq = _num(p.get("serving_quantity"))
    ss = (p.get("serving_size") or "").strip()
    total, n, each = _qty(p.get("quantity"))
    if not (sq and sq > 0):
        if not each:
            return None
        sq, ss = each, ""
    num = ("%g" % sq).replace(".", ",")
    bare = not ss or re.fullmatch(r"[\d.,]+\s*(g|gr|ml|cl|l)\.?", ss.lower())
    pack = bool(each and abs(each - sq) < 0.6) or bool(total and abs(total - sq) < 0.6)
    if not pack and total and bare:
        # Caja sin «6 x 23 g» escrito (138 g con ración de 23 g): si cabe un número entero de raciones y es de las cosas que
        # van en piezas (barritas, yogures, bollos…), cada ración es una unidad
        r = total / sq
        cats = " ".join(p.get("categories_tags") or [])
        if 2 <= round(r) <= 30 and abs(r - round(r)) < 0.03 and re.search(r"bars|yogh?urt|dessert|ice-cream|muffin|croissant|cake|madalena|magdalena|pastr", cats):
            pack, n = True, round(r)
    whole = bool(total and abs(total - sq) < 0.6)  # la «ración» es el envase entero
    if bare and not pack:
        return None  # una «ración» de X g sin más no dice nada (y si es 100 g, es lo mismo que la base): no se añade
    if whole and not (n and n > 1):
        # El envase entero: una bebida pequeña (lata, botellín) se toma entera y va por unidad; un paquete de comida, no
        # (por defecto se apunta en gramos; el paquete queda como medida)
        drink = unit == "ml" and sq <= 500
        label = _es_label(ss) if not bare else "1 %s (%s %s)" % ("envase" if unit == "ml" else "paquete", num, unit)
        per_unit = drink
    elif bare:
        label = "1 unidad (%s %s)" % (num, unit)
        per_unit = True
    else:
        label = _es_label(ss)
        per_unit = pack or bool(re.match(r"^\s*1\s+(%s)" % _UNIT_WORDS, label.lower()))
    out = {"label": label, "amount": sq, "unit": unit, "per_unit": per_unit}
    if n and pack:
        out["pack_units"] = n
    return out


def lookup(q, timeout=10):
    code = parse_code(q)
    url = "https://world.openfoodfacts.org/api/v2/product/%s.json?fields=%s" % (code, FIELDS)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise NotFound("Ese código no está en Open Food Facts (%s)" % code)
        raise ValidationError("Open Food Facts no responde (%s)" % e.code)
    except (urllib.error.URLError, OSError, ValueError):
        raise ValidationError("No se pudo consultar Open Food Facts; prueba en un rato")
    p = data.get("product") if data.get("status") in (1, "1", "success") or data.get("product") else None
    if not p:
        raise NotFound("Ese código no está en Open Food Facts (%s)" % code)
    n = p.get("nutriments") or {}
    kcal = _num(n.get("energy-kcal_100g"))
    if kcal is None and _num(n.get("energy_100g")) is not None:  # solo kJ
        kcal = round(_num(n.get("energy_100g")) / 4.184, 1)
    per100 = {"kcal": kcal, "protein_g": _num(n.get("proteins_100g")), "carbs_g": _num(n.get("carbohydrates_100g")), "fat_g": _num(n.get("fat_100g"))}
    # En ml: si la tabla es por 100 ml, si el envase viene en ml/cl/l o si es una bebida (Open Food Facts guarda muchas
    # bebidas «por 100 g» y sin envase, como el 7UP)
    cats = " ".join(p.get("categories_tags") or [])
    drink = re.search(r"en:(beverages|sodas|soft-drinks|waters|juices|fruit-juices|nectars|beers|wines|alcoholic-beverages|milks|plant-based-milk|dairy-drinks|energy-drinks|iced-teas|sports-drinks)\b", cats) \
        and not re.search(r"beverage-preparations|powder|instant|syrups", cats)
    unit = "ml" if (p.get("nutrition_data_per") or "").endswith("ml") or re.search(r"\d\s*(ml|cl|l)\b", (p.get("quantity") or "").lower()) or drink else "g"
    serving = _serving(p, unit)
    name = (p.get("product_name_es") or p.get("product_name") or p.get("generic_name_es") or "").strip()
    brand = tidy_brand((p.get("brands") or "").split(",")[0].strip()) or None
    name = tidy_name(name, brand)
    complete = all(v is not None for v in per100.values())
    if serving:
        k = serving["amount"] / 100
        serving.update({f: (None if v is None else round(v * k, 1)) for f, v in per100.items()})
    alc = _num(n.get("alcohol_100g")) if n.get("alcohol_100g") is not None else _num(n.get("alcohol"))  # % vol
    return {"code": code, "name": name or None, "brand": brand, "quantity": p.get("quantity") or None, "alcohol_pct": alc if alc and 0 < alc <= 100 else None,
            "unit": unit, "per100": per100, "complete": complete, "serving": serving,
            "image_url": p.get("image_front_url") or p.get("image_url") or None,
            "url": "https://world.openfoodfacts.org/product/%s" % code}


# ---- nombres y marcas como los escribiría una persona («Tortillas de trigo» · «Hacendado»), no como vienen en Open Food Facts
_BRAND_FIX = {"mercadona": "Mercadona", "hacendado": "Hacendado", "coca-cola services sa/nv": "Coca-Cola", "coca cola": "Coca-Cola",
              "pepsico nederland b.v.": "PepsiCo", "dia": "Dia", "lidl": "Lidl", "carrefour": "Carrefour", "eroski": "Eroski"}
_SMALL = {"de", "del", "la", "las", "el", "los", "y", "con", "sin", "a", "al", "en", "para", "por", "e", "o"}


def tidy_brand(b):
    """«MERCADONA» → «Mercadona», «COCA-COLA SERVICES SA/NV» → «Coca-Cola»; sin forma de empresa."""
    if not b:
        return None
    from .core import brand_short
    k = b.strip().lower()
    if k in _BRAND_FIX:
        return _BRAND_FIX[k]
    return brand_short(b) or None


def tidy_name(name, brand=None):
    """Nombre normal: sin la marca entre paréntesis, sin «6 »/«500 g» del envase y con mayúscula solo al principio
    (salvo las palabras de la marca y las siglas). «6 Maxi Tortillas Trigo» → «Maxi tortillas trigo»."""
    if not name:
        return name
    n = re.sub(r"\s+", " ", name).strip()
    bw = {w.lower() for w in re.findall(r"[\w-]+", brand or "") if len(w) >= 3}
    if brand:
        n = re.sub(r"\s*\(\s*%s\s*\)\s*$" % re.escape(brand), "", n, flags=re.I).strip()
    n = re.sub(r"\s*\b\d+(?:[.,]\d+)?\s*(?:g|gr|kg|ml|cl|l|ud|uds)\b\.?\s*$", "", n, flags=re.I).strip()  # «… 500 g» al final
    n = re.sub(r"^\d{1,2}\s+(?=[A-ZÁÉÍÓÚÑ])", "", n)  # «6 Maxi…», «9 Claras…»
    words = n.split(" ")
    caps = sum(1 for w in words if w[:1].isupper())
    if n.isupper() or (len(words) >= 2 and caps >= len(words) - 1 and caps >= 2):
        out = []
        for i, w in enumerate(words):
            lw = w.lower()
            if lw in bw or (w.isupper() and 2 <= len(w) <= 4 and not n.isupper()):  # la marca y las siglas, tal cual
                out.append(w if not w.isupper() or len(w) <= 4 else w.capitalize())
            elif i == 0:
                out.append(lw[:1].upper() + lw[1:])
            else:
                out.append(lw)
        n = " ".join(out)
    return n[:1].upper() + n[1:] if n else n
