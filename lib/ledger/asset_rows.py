"""Read only the stored snapshot JSON. Never evaluate workbook formulas."""
from decimal import Decimal, localcontext
import json
import re
import sys


def label(value):
    return re.sub(r'\s+', '', '' if value is None else str(value))


def text(value):
    if value is None:
        return None
    if not isinstance(value, str) or value.startswith('='):
        raise ValueError('invalid_label')
    return value.strip() or None


def number(value):
    token = str(value).strip()
    if not re.fullmatch(r'[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:[Ee][+-]?\d+)?', token):
        raise ValueError('invalid_amount')
    result = Decimal(token.replace(',', ''))
    # Bound scale and magnitude so even a full Excel sheet sums exactly at precision 1024.
    if abs(result.adjusted()) > 400 or len(result.as_tuple().digits) > 100:
        raise ValueError('invalid_amount')
    return format(result, 'f')


def columns(header, start, end, investment=False):
    names = [label(v) for v in header]

    def find(*options, optional=False):
        matches = [i for i in range(start, end) if names[i] in options]
        if not matches and optional:
            return None
        if len(matches) != 1:
            raise ValueError('invalid_header')
        return matches[0]

    fields = dict(type=find('항목', '자산종류', '부채종류', '투자상품종류', '종류'),
                  product=find('상품명'), institution=find('금융사', '금융기관', optional=True))
    if investment:
        fields.update(principal=find('투자원금'), valuation=find('평가금액'), rate=find('수익률'))
    else:
        fields.update(amount=find('금액'))
    return fields


def check_section_end(section, headers):
    if section and not headers:
        raise ValueError('missing_header')
    if section == '재무현황':
        raise ValueError('missing_finance_end')


def parse(rows):
    items = []
    section = sides = None
    headers = {}
    types = {}
    seen = set()
    for row in rows:
        cells = json.loads(row['raw_json'], parse_float=Decimal, parse_int=Decimal)
        labels = [label(v) for v in cells]
        first = next((v for v in labels if v), '')
        if not first:
            continue
        title = re.sub(r'^\d+[.)]', '', first)
        if sum(bool(v) for v in labels) == 1 and (title in ('재무현황', '투자현황')
                                                or (title != first and title.endswith('현황'))):
            check_section_end(section, headers)
            section = title if title in ('재무현황', '투자현황') else None
            if section and section in seen:
                raise ValueError('duplicate_section')
            if section:
                seen.add(section)
            headers, types, sides = {}, {}, None
            continue
        if not section:
            continue
        if not headers:
            if section == '재무현황' and '자산' in labels and '부채' in labels:
                sides = labels.index('자산'), labels.index('부채')
            elif '상품명' in labels:
                if section == '투자현황':
                    headers['investment'] = columns(cells, 0, len(cells), True)
                elif sides:
                    left, right = sides
                    headers['asset'] = columns(cells, left, right)
                    headers['liability'] = columns(cells, right, len(cells))
                else:
                    raise ValueError('missing_sides')
            continue
        if first in ('총자산', '총부채', '순자산', '총계', '합계'):
            if section == '재무현황':
                left, right = sides
                # Only the paired labels establish completeness. Ignore all total values.
                if len(labels) <= right or labels[left] != '총자산' or labels[right] != '총부채':
                    raise ValueError('missing_finance_end')
            section = None
            continue
        if section == '재무현황':
            mapped = {i for fields in headers.values() for i in fields.values()}
            if any(v and i not in mapped for i, v in enumerate(labels)):
                raise ValueError('unexpected_finance_column')
        for side, fields in headers.items():
            values = {k: cells[i] if i is not None and i < len(cells) else None for k, i in fields.items()}
            if not any(v is not None and v != '' for v in values.values()):
                continue
            kind = text(values.pop('type'))
            if kind:
                types[side] = kind
            if side != 'investment' and kind and all(v is None or v == '' for v in values.values()):
                continue  # Empty category in a merged cell.
            product = text(values.pop('product'))
            institution = text(values.pop('institution'))
            if not product or not types.get(side):
                raise ValueError('missing_product_or_type')
            amounts = {k: number(v) for k, v in values.items()}
            items.append(dict(sheet=row['sheet'], row_number=row['row_number'], side=side,
                              type=types[side], product=product, institution=institution, **amounts))
    check_section_end(section, headers)
    if not any(i['side'] in ('asset', 'liability') for i in items):
        raise ValueError('missing_finance')
    with localcontext() as ctx:
        ctx.prec = 1024

        def total(side):
            return sum((Decimal(i['amount']) for i in items if i['side'] == side), Decimal(0))

        assets, liabilities = total('asset'), total('liability')
        return dict(total_assets=format(assets, 'f'), total_liabilities=format(liabilities, 'f'),
                    net_assets=format(assets - liabilities, 'f'), items=items)


if __name__ == '__main__':
    try:
        json.dump(parse(json.load(sys.stdin)), sys.stdout, ensure_ascii=False)
    except ValueError as error:
        code = str(error)
        print(json.dumps(dict(reason=code if re.fullmatch('[a-z_]+', code) else 'invalid_snapshot')))
