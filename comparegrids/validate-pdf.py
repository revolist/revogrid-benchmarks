"""Independent, file-backed validation of the complete payment PDF.

Every page, visible row number, payment transaction ID and group/data count is
checked. Representative cells are compared with the pre-output grid snapshot;
this does not claim independent recomputation of every payment cell.
Requires PyMuPDF (fitz). No full-file JavaScript ArrayBuffer is created.
"""
import argparse
import bisect
import concurrent.futures
import multiprocessing
import json
import math
import pathlib
import re
import time

import fitz


def normal(value):
    return re.sub(r'\s+', ' ', str(value)).strip()


def words_text(words):
    return normal(' '.join(word[4] for word in sorted(words, key=lambda word: (round(word[1], 1), word[0]))))


def column_words(words, left, right):
    return [word for word in words if word[0] >= left - 0.6 and word[2] <= right + 0.6]


def expected_value(value, sample):
    prop = value['prop']
    if prop == '__panel':
        return 'Yes' if sample.get('selected', False) else 'No'
    if prop in ('4', '10') or prop.startswith('__bool'):
        return 'Yes' if value['excel']['value'] else 'No'
    return normal(value['printable'])


def check_sample(sample, words, group, boundaries):
    if sample['kind'] == 'group':
        assert group, f'Expected group at {sample["index"]}'
        actual = words_text(words)
        assert normal(actual[1:]) == normal(sample['label']), f'Group label differs at {sample["index"]}: {actual!r}'
        first = min(words, key=lambda word: (round(word[1], 1), word[0]))
        indent = (first[0] - boundaries[1] - 4) / 12
        assert math.isclose(indent, sample['depth'], abs_tol=0.1), f'Group indentation differs at {sample["index"]}'
        return
    assert not group, f'Expected payment at {sample["index"]}'
    for column, value in enumerate(sample['values'], start=1):
        actual = words_text(column_words(words, boundaries[column], boundaries[column + 1]))
        wanted = expected_value(value, sample)
        assert actual == wanted, f'Cell differs at {sample["index"]}:{value["prop"]}: {actual!r}/{wanted!r}'


def validate_range(path, expected, first_page=0, last_page=None):
    started = time.monotonic()
    columns = expected['columns']
    assert expected['displayColumns'] == len(columns), 'Invalid expected columns'
    assert all(isinstance(column.get('size'), (int, float)) for column in columns), 'Snapshot must include actual column sizes'
    widths = [52.5] + [max(24, (column['size'] or 100) * 0.75) for column in columns]
    boundaries = [24]
    for width in widths:
        boundaries.append(boundaries[-1] + width)
    samples = {sample['index']: sample for sample in expected['samples']}
    transaction = next(index + 1 for index, column in enumerate(columns) if column['prop'] == '__transactionId')
    checked, rows, groups, data, first_row = [], 0, 0, 0, None
    with fitz.open(path) as document:
        assert not document.needs_pass and document.page_count > 0, 'Unreadable PDF'
        last_page = document.page_count if last_page is None else last_page
        for page_index in range(first_page, last_page):
            page = document.load_page(page_index)
            words = page.get_text('words', sort=False)
            assert math.isclose(page.rect.width, boundaries[-1] + 24, abs_tol=0.1), 'Page omits or changes column widths'
            numbers = sorted([word for word in column_words(words, boundaries[0], boundaries[1]) if re.fullmatch(r'\d+', word[4])], key=lambda word: word[1])
            assert numbers or expected['rows'] == 0, f'Page {page_index + 1} has no visible rows'
            footer = [word for word in words if word[1] >= page.rect.height - 24]
            footer_text = words_text(footer)
            if first_row is None:
                rows = int(numbers[0][4]) - 1 if numbers else 0
                first_row = rows + 1
            first = rows + 1
            header_limit = numbers[0][1] if numbers else page.rect.height - 30
            headings = [word for word in words if word[1] < header_limit - 1]
            row_starts = [word[1] for word in numbers]
            row_buckets = [[] for _ in numbers]
            for word in words:
                if word[0] < boundaries[1] - 0.6 or word[1] >= page.rect.height - 30:
                    continue
                bucket = bisect.bisect_right(row_starts, word[1] + 0.6) - 1
                if bucket >= 0:
                    row_buckets[bucket].append(word)
            for index, column in enumerate([{'name': '#'}] + columns):
                heading = words_text(column_words(headings, boundaries[index], boundaries[index + 1]))
                expected_heading = column.get('name')
                if expected_heading is None:
                    expected_heading = column.get('prop', '')
                assert heading == normal(expected_heading), f'Header order/label differs on page {page_index + 1}, column {index}: {heading!r}'
            for local_index, number in enumerate(numbers):
                assert int(number[4]) == rows + 1, f'Missing/duplicate/out-of-order visible row at {rows + 1}'
                row_words = row_buckets[local_index]
                assert row_words, f'Visible row {rows + 1} has no content'
                first_word = min(row_words, key=lambda word: (round(word[1], 1), word[0]))
                group = first_word[4] in ('−', '+')
                if group:
                    groups += 1
                else:
                    data += 1
                    identity = words_text(column_words(row_words, boundaries[transaction], boundaries[transaction + 1]))
                    assert identity == str(rows + 30000000), f'Transaction ID differs at projected row {rows}: {identity!r}'
                if rows in samples:
                    check_sample(samples[rows], row_words, group, boundaries)
                    checked.append(rows)
                rows += 1
            assert footer_text == f'Projection rows {first}–{rows} / {expected["rows"]} | page {page_index + 1} | columns {len(widths)}', f'Incorrect page footer/range: {footer_text!r}'
        wanted = {index for index in samples if first_row - 1 <= index < rows}
        assert set(checked) == wanted, 'Some expected sample rows are missing from the page range'
    return {'status': 'success', 'rows': rows - first_row + 1, 'dataRows': data, 'groupRows': groups, 'columns': len(widths),
            'firstPage': first_page, 'lastPage': last_page, 'firstRow': first_row, 'lastRow': rows,
            'checkedSamples': checked, 'validationSeconds': time.monotonic() - started,
            'checks': ['Every page, row number, page footer/range and repeated column header',
                       'All payment transaction IDs and complete payment/group counts', 'Representative displayed cells, group labels and indentation'],
            'limits': 'Sampled displayed values are derived from the pre-output grid snapshot; not every formatted cell is independently recomputed. PDF parse validation is separate from timed file generation and first-page rendering.'}


def validate(path, expected, workers=1):
    started = time.monotonic()
    if not isinstance(workers, int) or workers < 1 or workers > 8:
        raise ValueError('PDF parser workers must be between 1 and 8')
    with fitz.open(path) as document:
        assert not document.needs_pass and document.page_count > 0, 'Unreadable PDF'
        pages = document.page_count
        assert document.metadata.get('keywords') == f'revogrid; rows={expected["rows"]}; columns={expected["displayColumns"] + 1}; pages={pages}', 'PDF metadata does not match the source snapshot'
    workers = min(workers, pages)
    width = math.ceil(pages / workers)
    ranges = [(first, min(pages, first + width)) for first in range(0, pages, width)]
    if workers == 1:
        parts = [validate_range(path, expected, 0, pages)]
    else:
        # Each worker opens its own document. PyMuPDF document instances are
        # never shared between processes or concurrently accessed by threads.
        with concurrent.futures.ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('spawn')) as executor:
            futures = [executor.submit(validate_range, str(path), expected, first, last) for first, last in ranges]
            parts = [future.result() for future in futures]
    next_page, next_row, rows, data, groups, checked = 0, 1, 0, 0, 0, []
    for part in parts:
        assert part['firstPage'] == next_page and part['firstRow'] == next_row, 'Missing/overlapping page or row range'
        assert part['rows'] == part['lastRow'] - part['firstRow'] + 1, 'Page range row count differs'
        next_page = part['lastPage']
        next_row = part['lastRow'] + 1
        rows += part['rows']; data += part['dataRows']; groups += part['groupRows']; checked += part['checkedSamples']
    assert next_page == pages and next_row == expected['rows'] + 1, 'Page/row ranges do not cover the complete PDF'
    assert (rows, data, groups) == (expected['rows'], expected['dataRows'], expected['groupRows']), 'Complete projected row/group/data counts differ'
    assert len(checked) == len(set(checked)) and set(checked) == {sample['index'] for sample in expected['samples']}, 'Missing/duplicate representative samples'
    return {'status': 'success', 'rows': rows, 'dataRows': data, 'groupRows': groups, 'columns': expected['displayColumns'] + 1,
            'pages': pages, 'checkedSamples': checked, 'workers': workers, 'pageRanges': ranges,
            'validationSeconds': time.monotonic() - started, 'workerSeconds': [part['validationSeconds'] for part in parts],
            'checks': parts[0]['checks'] + ['Contiguous complete page/row ranges merged in the parent'], 'limits': parts[0]['limits']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf')
    parser.add_argument('expected')
    parser.add_argument('--output')
    parser.add_argument('--workers', type=int, default=1)
    args = parser.parse_args()
    try:
        result = validate(args.pdf, json.loads(pathlib.Path(args.expected).read_text()), args.workers)
    except Exception as error:
        result = {'status': 'failed', 'error': str(error)}
    if args.output:
        pathlib.Path(args.output).write_text(json.dumps(result, indent=2))
    print(json.dumps(result))
    raise SystemExit(0 if result['status'] == 'success' else 1)
