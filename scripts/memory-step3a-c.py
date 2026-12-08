#!/usr/bin/env python3
"""Step 3a-C: general_fact Extractor with a referent field and a self-containment check.

Commands: build / train --fold k / predict [--resume] / negatives / check / check-gold --review md / score /
finalize --review md / selftest.
Preregistration: docs/Memory research/xion-memory-research-docs/memory-storage-routing-design.md
("Step 3a-C - general_fact Extractor with a referent field and a self-containment check", incl. the
2026-12-08 folds and pre-run-review amendments). Reuses scripts/memory-step3a.py (KEYS, scoring helpers, finalize math) and
scripts/memory-extractor-tune.py (trainer, hyperparameters, generation) via importlib. No API calls.
Private rule: never print conversation text, values, referents or raw outputs. Only counts, ids, keys, booleans.
Run with the private train-env python, HF_HUB_OFFLINE=1, nice -n 19.
"""
import argparse
import importlib.util
import json
import math
import os
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")
HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name, fn):
    spec = importlib.util.spec_from_file_location(name, f"{HERE}/{fn}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


S = _load("step3a", "memory-step3a.py")
RR = _load("step3a_r", "memory-step3a-r.py")
ROOT = S.ROOT
OUT = f"{ROOT}/step3a-c"
DATA = f"{OUT}/data"
A3, A3B, A3R = f"{ROOT}/step3a", f"{ROOT}/step3a-b", f"{ROOT}/step3a-r"
NFOLDS = 5
CKPT_EVERY = 5
LABEL_SELF, LABEL_NOT = "SELF_CONTAINED", "NOT"
MARKS = ("같음", "다름")
LABEL_SHA256 = "54b54889bf8726657b221e46d29ea026b362b864d3120876f62274b5c135bb69"
END_TOKEN = "<|im_end|>"
CHECKER_TAIL = "<|im_start|>assistant\n<think>\n\n</think>\n\n"   # Qwen3.5 non-thinking generation prompt
NEG_SHEET, NEG_SIDECAR = "checker-negatives-review.md", "checker-negatives.json"


def ser(u):
    return json.dumps(u, ensure_ascii=False, separators=(",", ":"))


def ensure_out():
    for d in (OUT, DATA, f"{OUT}/cv"):
        os.makedirs(d, mode=0o700, exist_ok=True)
        os.chmod(d, 0o700)


def wjson(path, obj):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.chmod(path, 0o600)


def wtext(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(path, 0o600)


# --------------------------------------------------------------------------- pure helpers
def make_target(key, referent, value, evidence_ids):
    """Training target: fixed key order, compact JSON."""
    return ser({"payload": {"attributeKey": key, "subject": "USER", "referent": referent, "value": value},
                "evidenceTurnIds": evidence_ids})


def target_evidence(gold_ids, bundle_ids, anchor_id):
    """(ids, fell_back): gold ∩ bundle in bundle order, else [anchor]."""
    g = set(gold_ids)
    e = [t for t in bundle_ids if t in g]
    return (e, False) if e else ([anchor_id], True)


def assign_folds(item_ids, bundles, episode_of, n=NFOLDS):
    """Union-find groups (same episode and a shared turn), then size-desc / min-itemId order, each group to the
    fold with the fewest items (ties: lowest index). Returns (fold_of, groups)."""
    parent = {i: i for i in item_ids}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    owner = {}
    for i in item_ids:
        for t in bundles[i]:
            k = (episode_of[i], t)
            if k in owner:
                parent[find(i)] = find(owner[k])
            else:
                owner[k] = i
    gr = {}
    for i in item_ids:
        gr.setdefault(find(i), []).append(i)
    groups = sorted((sorted(g) for g in gr.values()), key=lambda g: (-len(g), g[0]))
    sizes, fold_of = [0] * n, {}
    for g in groups:
        k = min(range(n), key=lambda j: (sizes[j], j))
        for i in g:
            fold_of[i] = k
        sizes[k] += len(g)
    return fold_of, groups


def parse_c(raw):
    """(status, key, referent, value, evidence): status in ok|malformed|invalid_key. Strict schema: exact top-level
    and payload keys, subject USER, referent str|null, value str, evidenceTurnIds a list of strings."""
    bad = ("malformed", None, None, None, None)
    try:
        obj = json.loads(raw)
    except Exception:
        return bad
    if not isinstance(obj, dict) or set(obj) != {"payload", "evidenceTurnIds"}:
        return bad
    p, ev = obj["payload"], obj["evidenceTurnIds"]
    if not isinstance(p, dict) or set(p) != {"attributeKey", "subject", "referent", "value"} or p["subject"] != "USER":
        return bad
    if not isinstance(ev, list) or not all(isinstance(x, str) for x in ev):
        return bad
    if not isinstance(p["value"], str) or not (p["referent"] is None or isinstance(p["referent"], str)) \
            or not isinstance(p["attributeKey"], str):
        return bad
    if p["attributeKey"] not in S.KEYS:
        return "invalid_key", p["attributeKey"], p["referent"], p["value"], ev
    return "ok", p["attributeKey"], p["referent"], p["value"], ev


def classify_c(item, raw):
    """(reason | 'NEEDS_OWNER', key, referent, value). Order as step 3a: gold family, parse, key validity, key match."""
    status, key, ref, value, _ = parse_c(raw)
    if item["goldFamily"] != "general_fact":
        return "gold_not_general_fact", key, ref, value
    if status == "malformed":
        return "malformed", key, ref, value
    if status == "invalid_key":
        return "invalid_key", key, ref, value
    if key != item["goldKey"]:
        return "key_mismatch", key, ref, value
    return "NEEDS_OWNER", key, ref, value


def checker_user(key, value):
    """The checker sees nothing but attributeKey and value."""
    return ser({"attributeKey": key, "value": value})


def checkable(raw):
    """Parsed proposal the checker can look at: well-formed structure (a registered key is not required)."""
    st = parse_c(raw)
    return st[0] != "malformed"


def decide(reader_gf_ids, preds, checks):
    """-> (proposals, held, unchecked). Malformed outputs cannot be checked and stay proposals (mechanically wrong);
    a checked output is a proposal only if the checker said SELF_CONTAINED."""
    prop, held, missing = [], [], []
    for i in reader_gf_ids:
        raw = preds.get(i)
        if raw is None:
            continue
        if not checkable(raw):
            prop.append(i)
            continue
        c = checks.get(i)
        if c is None:
            missing.append(i)
        elif c == LABEL_SELF:
            prop.append(i)
        else:
            held.append(i)
    return prop, held, missing


def can_inherit(old_key, new_key, old_value, new_value, pred_value, old_pred_value, old_mark):
    """A step 3a mark carries over only when old and new gold key and value are equal, the predicted string is
    identical to step 3a's prediction and a mark exists."""
    return bool(old_key is not None and old_key == new_key and old_value is not None and old_value == new_value
                and old_mark in MARKS and old_pred_value is not None and pred_value == old_pred_value)


def norm_ws(s):
    return " ".join(s.split())


def verbatim(value, anchor_text):
    return isinstance(value, str) and norm_ws(value) != "" and norm_ws(value) in norm_ws(anchor_text)


def anchor_text_of(messages):
    return json.loads(messages[1]["content"])["anchor"]["text"]


def cell(v):
    return S.cell("" if v is None else v)


# --------------------------------------------------------------------------- review markdown
HEAD5 = ["| id | attributeKey | gold value (new) | predicted value | 같음/다름 |", "| --- | --- | --- | --- | --- |"]
HEAD4 = ["| id | gold referent | predicted referent | 같음/다름 |", "| --- | --- | --- | --- |"]
SECTION_CELLS = {"A": 5, "B": 5, "C": 5, "D": 4}


def norm_mark(m):
    return "같음" if m.startswith("같음") else "다름" if m.startswith("다름") else ""


def read_review(text):
    """-> {section letter: {id8: normalized mark}} for rows under '## A' .. '## D' headings. A duplicate id inside a
    section or across A/B/C aborts (D repeats ids on purpose)."""
    out, sec, seen = {k: {} for k in SECTION_CELLS}, None, set()
    for line in text.splitlines():
        if line.startswith("## "):
            sec = line[3:4] if line[3:4] in out else None
            continue
        if sec is None or not line.startswith("|"):
            continue
        c = S.split_row(line)
        if len(c) != SECTION_CELLS[sec] or c[0] in ("id", "---"):
            continue
        if c[0] in out[sec] or (sec != "D" and c[0] in seen):
            raise SystemExit(f"DUPLICATE_REVIEW_ID {c[0]}")
        if sec != "D":
            seen.add(c[0])
        out[sec][c[0]] = norm_mark(c[-1])
    return out


def finalize_c(score, review):
    """Section A + inherited marks decide; B and D are report-only (D never touches pass)."""
    a_ids, c_marks = score["review"]["sectionA"], score["review"]["inheritedMarks"]
    marks, bad = {}, 0
    for i in a_ids:
        if i not in review["A"]:
            bad += 1
        else:
            marks[("train", i)] = review["A"][i]
    extra = [i for i in review["A"] if i not in set(a_ids)]
    for i, m in c_marks.items():
        marks[("train", i)] = m
    sc = {"train": {"proposals": score["proposals"], "wrongMechanicalTotal": score["wrongMechanicalTotal"],
                    "misses": score["misses"]},
          "eval": {"proposals": 0, "wrongMechanicalTotal": 0, "misses": 0}}
    res = S.finalize_core(sc, marks)
    res["missingRows"], res["unexpectedRows"] = bad, len(extra)
    res["pass"] = bool(res["pass"] and bad == 0 and not extra)
    b = [m for m in review["B"].values() if m]
    res["heldReportOnly"] = {"rows": len(review["B"]), "marked": len(b), "same": b.count("같음"), "different": b.count("다름")}
    d = [m for m in review["D"].values() if m]
    res["referentReportOnly"] = {"rows": len(review["D"]), "marked": len(d), "same": d.count("같음"), "different": d.count("다름")}
    nc = score.get("report", {}).get("withoutCheck", {})
    if nc:
        allm = {**review["A"], **review["B"], **c_marks}
        ids = nc["needsOwnerIds"]
        unm = [i for i in ids if allm.get(i, "") not in MARKS]
        n, mech = nc["proposals"], nc["wrongMechanicalTotal"]
        wrong = None if unm else mech + sum(1 for i in ids if allm[i] == "다름")
        res["withoutCheck"] = {"proposals": n, "wrongMechanical": mech, "needsOwnerUnmarked": len(unm),
                               "wrong": wrong, "wrongRate": (wrong / n if wrong is not None and n else None)}
    return res


# --------------------------------------------------------------------------- build
def cmd_build(_):
    ensure_out()
    sys_msg = open(f"{OUT}/instructions.txt", encoding="utf-8").read()
    items3b = S.jl(f"{A3B}/items.jsonl")
    reader = {r["itemId"]: r["label"] for r in S.jl(f"{A3B}/reader.pred.jsonl")}
    rdr = {r["itemId"]: r for r in S.jl(f"{ROOT}/reader-tuning/data/train.jsonl")}
    import hashlib
    raw_labels = open(f"{OUT}/labels-draft.jsonl", "rb").read()
    if hashlib.sha256(raw_labels).hexdigest() != LABEL_SHA256:
        raise SystemExit("LABEL_FILE_SHA256_MISMATCH")
    labels = [json.loads(l) for l in raw_labels.decode("utf-8").splitlines() if l.strip()]
    lab = {r["itemId"]: r for r in labels}
    if len(lab) != len(labels):
        raise SystemExit("DUPLICATE_LABELS")
    S.write_jl(f"{OUT}/labels.jsonl", [dict(r, ownerReviewed=True) for r in labels])
    ids = [i["itemId"] for i in items3b]
    gf_ids = [i["itemId"] for i in items3b if i["goldFamily"] == "general_fact"]
    if set(lab) != set(gf_ids) or len(items3b) != 72 or set(reader) != set(ids):
        raise SystemExit("LABELS_OR_READER_DO_NOT_MATCH_ITEMS")
    if any(r["attributeKey"] not in S.KEYS for r in labels):
        raise SystemExit("LABEL_KEY_NOT_REGISTERED")
    key_diff = sum(1 for i in items3b if i["goldFamily"] == "general_fact" and lab[i["itemId"]]["attributeKey"] != i["goldKey"])
    if key_diff:
        raise SystemExit("LABEL_KEY_DIFFERS_FROM_OLD_GOLD")
    for r in labels:
        if not (r["referent"] is None or isinstance(r["referent"], str)):
            raise SystemExit("LABEL_REFERENT_TYPE")
        if not isinstance(r["value"], str) or not r["value"].strip():
            raise SystemExit("LABEL_VALUE_EMPTY_OR_NOT_STRING")
    bundles = {i["itemId"]: i["bundleTurnIds"] for i in items3b}
    episode_of = {i: rdr[i]["episodeId"] for i in ids}
    for i in items3b:
        if rdr[i["itemId"]]["anchorTurnId"] not in i["bundleTurnIds"]:
            raise SystemExit("ANCHOR_NOT_IN_BUNDLE")
    fold_of, groups = assign_folds(ids, bundles, episode_of)
    for g in groups:
        if len({fold_of[i] for i in g}) != 1:
            raise SystemExit("GROUP_SPLIT")
    rows, fallback, train_rows = [], 0, []
    for it in items3b:
        iid = it["itemId"]
        user = it["extractorMessages"][1]
        if user["role"] != "user":
            raise SystemExit("USER_MESSAGE_ROLE")
        msgs = [{"role": "system", "content": sys_msg}, {"role": "user", "content": user["content"]}]
        if msgs[1]["content"] != it["extractorMessages"][1]["content"]:
            raise SystemExit("USER_NOT_BYTE_IDENTICAL")
        target = None
        if it["goldFamily"] == "general_fact":
            l = lab[iid]
            ev, fb = target_evidence(it["goldEvidenceTurnIds"], it["bundleTurnIds"], rdr[iid]["anchorTurnId"])
            fallback += fb
            target = make_target(l["attributeKey"], l["referent"], l["value"], ev)
            train_rows.append({"itemId": iid, "fold": fold_of[iid],
                               "messages": msgs + [{"role": "assistant", "content": target}]})
        rows.append({"itemId": iid, "fold": fold_of[iid], "goldFamily": it["goldFamily"], "readerLabel": reader[iid],
                     "messages": msgs, "target": target, "anchorTurnId": rdr[iid]["anchorTurnId"],
                     "bundleTurnIds": it["bundleTurnIds"]})
    S.write_jl(f"{OUT}/items.jsonl", rows)
    S.write_jl(f"{DATA}/train.jsonl", train_rows)
    wjson(f"{OUT}/folds.json", {"foldOf": fold_of, "groups": groups})
    all_n = [sum(1 for i in ids if fold_of[i] == k) for k in range(NFOLDS)]
    gf_n = [sum(1 for i in gf_ids if fold_of[i] == k) for k in range(NFOLDS)]
    rgf_n = [sum(1 for r in rows if r["fold"] == k and r["readerLabel"] == "general_fact") for k in range(NFOLDS)]
    print(json.dumps({"items": len(rows), "labels": len(labels), "labelKeyDiffersFromOldGold": key_diff, "labelSha256Ok": True,
                      "evidenceFallbackToAnchor": fallback, "groups": len(groups),
                      "largestGroup": max(len(g) for g in groups), "foldSizesAll": all_n, "foldSizesGeneralFact": gf_n,
                      "readerGeneralFactPerFold": rgf_n, "readerGeneralFactTotal": sum(rgf_n),
                      "trainRows": len(train_rows), "userByteIdentical": True}, sort_keys=True))


# --------------------------------------------------------------------------- train
def cmd_train(a):
    ensure_out()
    out = f"{OUT}/cv/f{a.fold}"
    if os.path.exists(out):
        raise SystemExit(f"FOLD_DIR_EXISTS f{a.fold}")
    E = S.load_E()
    E.DATA = DATA
    a.model, a.offload_activations, a.max_steps = "4b", False, 0
    a.checkpoint_every = CKPT_EVERY
    a.out = out
    E.cmd_train(a)
    log = json.load(open(f"{a.out}/train-log.json"))["log"]
    per = {}
    for r in log:
        per.setdefault(r["epoch"], []).append(r["loss"])
    print(json.dumps({"fold": a.fold, "epochMeanLoss": {str(k): round(sum(v) / len(v), 4) for k, v in sorted(per.items())}}))


# --------------------------------------------------------------------------- predict
def _gen(torch, E, tok, model, messages):
    x = tok(E.chat_ids(tok, messages, True), add_special_tokens=False, return_tensors="pt").input_ids.to("cuda:0")
    with torch.no_grad():
        out = model.generate(input_ids=x, max_new_tokens=E.MAX_NEW, do_sample=False,
                             pad_token_id=tok.pad_token_id or tok.eos_token_id)
    return tok.decode(out[0, x.shape[1]:], skip_special_tokens=True)


def verify_rows(rows, items_by_id, trainfit):
    """Problem string or None: every row's adapter is cv/f{fold}, the fold is the item's own fold (held-out rows) or
    another fold (train-fit rows, gold general_fact only), and no (fold, item) repeats."""
    seen = set()
    for r in rows:
        k, it = r.get("fold"), items_by_id.get(r.get("itemId"))
        if it is None:
            return "ROW_UNKNOWN_ITEM"
        if r.get("adapter") != f"{OUT}/cv/f{k}":
            return "ROW_ADAPTER_MISMATCH"
        if trainfit and (it["fold"] == k or it["goldFamily"] != "general_fact"):
            return "TRAINFIT_ROW_FOLD"
        if not trainfit and it["fold"] != k:
            return "PRED_ROW_FOLD"
        if (k, r["itemId"]) in seen:
            return "ROW_DUPLICATE"
        seen.add((k, r["itemId"]))
    return None


def cmd_predict(a):
    ensure_out()
    import torch
    E = S.load_E()
    items = S.jl(f"{OUT}/items.jsonl")
    by_id = {i["itemId"]: i for i in items}
    pp, tp = f"{OUT}/pred.jsonl", f"{OUT}/trainfit.jsonl"
    if (os.path.exists(pp) or os.path.exists(tp)) and not a.resume:
        raise SystemExit("PRED_FILES_EXIST_USE_RESUME")
    old_p = S.jl(pp) if os.path.exists(pp) else []
    old_t = S.jl(tp) if os.path.exists(tp) else []
    for rows, tf in ((old_p, False), (old_t, True)):
        prob = verify_rows(rows, by_id, tf)
        if prob:
            raise SystemExit(prob)
    done_p = {r["itemId"] for r in old_p}
    done_t = {(r["fold"], r["itemId"]) for r in old_t}
    folds = [a.fold] if a.fold is not None else range(NFOLDS)
    counts = {}
    for k in folds:
        held = [i for i in items if i["fold"] == k and i["readerLabel"] == "general_fact" and i["itemId"] not in done_p]
        own = [i for i in items if i["fold"] != k and i["goldFamily"] == "general_fact" and (k, i["itemId"]) not in done_t]
        if not held and not own:
            continue
        adir = f"{OUT}/cv/f{k}"
        if not os.path.isfile(f"{adir}/adapter_config.json"):
            raise SystemExit(f"ADAPTER_MISSING f{k}")
        tok, model = E.load_model("4b", adapter=adir)
        model.eval()
        for path, group in ((pp, held), (tp, own)):
            with open(path, "a", encoding="utf-8") as f:
                for it in group:
                    raw = _gen(torch, E, tok, model, it["messages"])
                    f.write(json.dumps({"itemId": it["itemId"], "fold": k, "adapter": adir, "raw": raw},
                                       ensure_ascii=False) + "\n")
                    f.flush()
        counts[str(k)] = {"heldOut": len(held), "trainFit": len(own)}
        del model
        torch.cuda.empty_cache()
    for p in (pp, tp):
        if os.path.exists(p):
            os.chmod(p, 0o600)
    print(json.dumps({"generated": counts}))


# --------------------------------------------------------------------------- check
def render_checker(tok, msgs):
    """Non-thinking prompt through the tokenizer's template; no fallback if the kwarg is unsupported, and the tail is
    asserted so a template that silently ignores it cannot score under a thinking prompt."""
    try:
        text = tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True, enable_thinking=False)
    except TypeError as e:
        raise SystemExit("CHECKER_TEMPLATE_ENABLE_THINKING_UNSUPPORTED") from e
    if not text.endswith(CHECKER_TAIL):
        raise SystemExit("CHECKER_PROMPT_TAIL_UNEXPECTED")
    return text


def label_ids(tok, prompt, label):
    """(prompt ids, label+end ids, joint tokenization equals the concatenation). The model's own sequence is
    prompt ids followed by the label's own tokens, so the concatenation is what gets scored."""
    p = tok(prompt, add_special_tokens=False).input_ids
    l = tok(label + END_TOKEN, add_special_tokens=False).input_ids
    joint = tok(prompt + label + END_TOKEN, add_special_tokens=False).input_ids
    if l[-1] != tok.convert_tokens_to_ids(END_TOKEN):
        raise SystemExit("CHECKER_END_TOKEN")
    return p, l, joint == p + l


def seq_logprob(rows, l_ids):
    """rows[j] = logits at the position that predicts l_ids[j]; returns the summed log-probability."""
    import torch
    lp = torch.log_softmax(rows.float(), dim=-1)
    return float(sum(lp[j, t] for j, t in enumerate(l_ids)))


def p_self(lp_self, lp_not):
    """Softmax probability of SELF_CONTAINED over the two sequence log-probabilities."""
    m = max(lp_self, lp_not)
    es, en = math.exp(lp_self - m), math.exp(lp_not - m)
    return es / (es + en)


def run_checker(torch, tok, model, sys_msg, pairs):
    """pairs [(attributeKey, value)] -> rows with the full-sequence decision (base model, key and value only)."""
    firsts = {L: tok(L + END_TOKEN, add_special_tokens=False).input_ids[0] for L in (LABEL_SELF, LABEL_NOT)}
    if firsts[LABEL_SELF] == firsts[LABEL_NOT]:
        raise SystemExit("CHECKER_FIRST_TOKENS_EQUAL")
    out = []
    for k, v in pairs:
        prompt = render_checker(tok, [{"role": "system", "content": sys_msg}, {"role": "user", "content": checker_user(k, v)}])
        sums, top1, merged = {}, None, False
        for L in (LABEL_SELF, LABEL_NOT):
            p, l, same = label_ids(tok, prompt, L)
            merged = merged or not same
            x = torch.tensor([p + l]).to("cuda:0")
            with torch.no_grad():
                rows = model(input_ids=x, logits_to_keep=len(l) + 1, use_cache=False).logits[0, :len(l)].float()
            sums[L] = seq_logprob(rows, l)
            if top1 is None:
                top1 = int(rows[0].argmax())
        ls, ln = sums[LABEL_SELF], sums[LABEL_NOT]
        out.append({"label": LABEL_SELF if ls > ln else LABEL_NOT, "pSelf": p_self(ls, ln), "logpSelf": ls, "logpNot": ln,
                    "top1IsLabelFirst": top1 in firsts.values(), "jointTokenizationMerges": merged})
    return out


def summarize_checker(rows):
    n = len(rows)
    return {"n": n, "top1IsLabelFirst": f"{sum(r['top1IsLabelFirst'] for r in rows)}/{n}",
            "jointTokenizationMerges": sum(r["jointTokenizationMerges"] for r in rows)}


def collect_values(sources):
    """sources: list of (path, value parser, key parser) -> [(itemId, key, value)] distinct by (itemId, value)."""
    seen = {}
    for path, pv, pk in sources:
        if not os.path.exists(path):
            continue
        for r in S.jl(path):
            v, k = pv(r["raw"]), pk(r["raw"])
            if v is None or k is None:
                continue
            seen.setdefault((r["itemId"], v), k)
    return [(i, k, v) for (i, v), k in sorted(seen.items())]


def _v3a(raw):
    st, _, v = S.parse_proposal(raw)
    return v if st in ("ok", "invalid_key") and isinstance(v, str) else None


def _key3a(raw):
    st, k, _ = S.parse_proposal(raw)
    return k if st in ("ok", "invalid_key") else None


def negative_candidates(labels):
    """Earlier-run predictions (3a, 3a-R, 3a-B) for gold general_fact items, minus values equal to the new gold.
    Never reads this step's own predictions."""
    srcs = [(f"{A3}/pred.jsonl", _v3a, _key3a), (f"{A3R}/pred-R1.jsonl", _v3a, _key3a),
            (f"{A3R}/pred-R2.jsonl", _v3a, _key3a), (f"{A3B}/pred.jsonl", _v3a, _key3a)]
    return [(i, k, v) for (i, k, v) in collect_values(srcs) if i in labels and v != labels[i]["value"]]


def cmd_negatives(_):
    ensure_out()
    sheet, side = f"{OUT}/{NEG_SHEET}", f"{OUT}/{NEG_SIDECAR}"
    if os.path.exists(sheet) or os.path.exists(side):
        raise SystemExit("NEGATIVES_SHEET_EXISTS")
    labels = {r["itemId"]: r for r in S.jl(f"{OUT}/labels.jsonl")}
    cands = negative_candidates(labels)
    rows = [{"row": f"n{n:03d}", "itemId": i, "key": k, "value": v} for n, (i, k, v) in enumerate(cands, 1)]
    lines = ["# Step 3a-C checker negatives review", "",
             "각 값이 대화 없이 혼자 읽혀도 뜻이 서는지 `SELF_CONTAINED` 또는 `NOT`을 마지막 칸에 적는다.", "",
             "| row | item | attributeKey | value | 판정 |", "| --- | --- | --- | --- | --- |"]
    lines += [f"| {r['row']} | {r['itemId'][:8]} | {r['key']} | {cell(r['value'])} |  |" for r in rows]
    wtext(sheet, "\n".join(lines) + "\n")
    wjson(side, rows)
    print(json.dumps({"negativeRows": len(rows), "items": len({r["itemId"] for r in rows})}))


def read_neg_marks(text):
    """{row id: SELF_CONTAINED|NOT|''}; a duplicate row id aborts."""
    out = {}
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        c = S.split_row(line)
        if len(c) != 5 or c[0] in ("row", "---"):
            continue
        if c[0] in out:
            raise SystemExit(f"DUPLICATE_REVIEW_ID {c[0]}")
        out[c[0]] = c[4].strip()
    return out


def _load_checker(E):
    tok, model = E.load_model("4b", adapter=None)
    model.eval()
    return tok, model, open(f"{OUT}/checker-prompt.txt", encoding="utf-8").read()


def cmd_check(_):
    ensure_out()
    path = f"{OUT}/check.jsonl"
    if os.path.exists(path):
        raise SystemExit("CHECK_FILE_EXISTS")
    import torch
    E = S.load_E()
    labels = {r["itemId"]: r for r in S.jl(f"{OUT}/labels.jsonl")}
    todo = []
    for r in S.jl(f"{OUT}/pred.jsonl"):
        st, k, _, v, _ = parse_c(r["raw"])
        if st != "malformed":
            todo.append((r["itemId"], "pred", k, v))
    for i, l in labels.items():
        todo.append((i, "gold", l["attributeKey"], l["value"]))
    tok, model, sys_msg = _load_checker(E)
    res = run_checker(torch, tok, model, sys_msg, [(k, v) for _, _, k, v in todo])
    rows = [dict(r, itemId=i, source=src) for (i, src, _, _), r in zip(todo, res)]
    S.write_jl(path, rows)
    c = {s: {LABEL_SELF: 0, LABEL_NOT: 0} for s in ("pred", "gold")}
    for r in rows:
        c[r["source"]][r["label"]] += 1
    print(json.dumps({"checked": len(rows), "labels": c, **summarize_checker(rows)}, sort_keys=True))


def cmd_check_gold(a):
    ensure_out()
    path = f"{OUT}/check-negatives.jsonl"
    if os.path.exists(path):
        raise SystemExit("CHECK_NEGATIVES_FILE_EXISTS")
    side = json.load(open(f"{OUT}/{NEG_SIDECAR}", encoding="utf-8"))
    marks = read_neg_marks(open(a.review, encoding="utf-8").read())
    if set(marks) != {r["row"] for r in side}:
        raise SystemExit("NEG_REVIEW_ROWS_DIFFER")
    if any(m not in (LABEL_SELF, LABEL_NOT) for m in marks.values()):
        raise SystemExit("NEG_REVIEW_NOT_FULLY_MARKED")
    import torch
    E = S.load_E()
    tok, model, sys_msg = _load_checker(E)
    res = run_checker(torch, tok, model, sys_msg, [(r["key"], r["value"]) for r in side])
    rows = [dict(r, row=s["row"], itemId=s["itemId"], ownerMark=marks[s["row"]]) for s, r in zip(side, res)]
    S.write_jl(path, rows)
    agree = sum(1 for r in rows if r["label"] == r["ownerMark"])
    print(json.dumps({"checked": len(rows), "ownerNot": sum(1 for r in rows if r["ownerMark"] == LABEL_NOT),
                      "ownerSelf": sum(1 for r in rows if r["ownerMark"] == LABEL_SELF), "agree": agree,
                      **summarize_checker(rows)}, sort_keys=True))


# --------------------------------------------------------------------------- score
def mech_counts(items_by_id, ids, preds):
    """ids -> (mechanical wrong by reason, NEEDS_OWNER rows)."""
    wrong, needs = {}, []
    for i in ids:
        reason, key, ref, val = classify_c(items_by_id[i], preds[i])
        if reason == "NEEDS_OWNER":
            needs.append((i, key, ref, val))
        else:
            wrong[reason] = wrong.get(reason, 0) + 1
    return wrong, needs


def checker_accuracy(neg_rows, gold_chk):
    """Checker vs the owner's marks on earlier-run values, and on the gold values (all positives)."""
    gpos = sum(1 for r in gold_chk if r["label"] == LABEL_SELF)
    out = {"goldPositives": {"selfContained": gpos, "total": len(gold_chk)}, "ownerMarkedNegatives": None}
    if neg_rows is not None:
        on = [r for r in neg_rows if r["ownerMark"] == LABEL_NOT]
        os_ = [r for r in neg_rows if r["ownerMark"] == LABEL_SELF]
        out["ownerMarkedNegatives"] = {"rows": len(neg_rows), "ownerNot": len(on), "ownerSelf": len(os_),
                                       "checkerNotOnOwnerNot": sum(1 for r in on if r["label"] == LABEL_NOT),
                                       "checkerSelfOnOwnerSelf": sum(1 for r in os_ if r["label"] == LABEL_SELF)}
    return out


def confirmed_wrong(path):
    """train block of an earlier step's final.json, or null."""
    if not os.path.exists(path):
        return None
    t = json.load(open(path))["train"]
    return {"proposals": t["proposals"], "wrong": t["wrong"], "wrongRate": t["wrongRate"]}


def cmd_score(_):
    items = {r["itemId"]: r for r in S.jl(f"{OUT}/items.jsonl")}
    labels = {r["itemId"]: r for r in S.jl(f"{OUT}/labels.jsonl")}
    for i, it in items.items():
        it["goldKey"] = labels[i]["attributeKey"] if i in labels else None
        it["goldValue"] = labels[i]["value"] if i in labels else None
    pred_rows = S.jl(f"{OUT}/pred.jsonl")
    prob = verify_rows(pred_rows, items, False)
    tpath = f"{OUT}/trainfit.jsonl"
    tf_rows = S.jl(tpath) if os.path.exists(tpath) else []
    prob = prob or verify_rows(tf_rows, items, True)
    if prob:
        raise SystemExit(prob)
    preds = {r["itemId"]: r["raw"] for r in pred_rows}
    chk_rows = S.jl(f"{OUT}/check.jsonl")
    checks = {r["itemId"]: r["label"] for r in chk_rows if r["source"] == "pred"}
    gold_chk = [r for r in chk_rows if r["source"] == "gold"]
    ngp = f"{OUT}/check-negatives.jsonl"
    neg_rows = S.jl(ngp) if os.path.exists(ngp) else None
    rgf = [i for i, it in items.items() if it["readerLabel"] == "general_fact"]
    if set(preds) != set(rgf):
        raise SystemExit(f"PRED_SET_DIFFERS_FROM_READER_GF {len(preds)}/{len(rgf)}")
    gold_gf = [i for i, it in items.items() if it["goldFamily"] == "general_fact"]
    prop, held, missing = decide(rgf, preds, checks)
    if missing:
        raise SystemExit(f"CHECK_MISSING {len(missing)}")
    # step 3a marks, inherited only for identical gold key/value and identical predicted string
    items3a = {r["itemId"]: r for r in S.jl(f"{A3}/items.jsonl")}
    old_marks = S.read_marks(open(f"{A3}/owner-review.normalized.md", encoding="utf-8").read())
    old_pred = {}
    for r in S.jl(f"{A3}/pred.jsonl"):
        st, _, v = S.parse_proposal(r["raw"])
        old_pred[r["itemId"]] = v if st == "ok" else None

    def split_needs(needs):
        a_rows, inh = [], []
        for (i, key, ref, val) in needs:
            o = items3a.get(i)
            m = old_marks.get((o["split"], i[:8]), "") if o else ""
            row = {"id": i, "key": key, "goldValue": labels[i]["value"], "goldReferent": labels[i]["referent"],
                   "predReferent": ref, "predValue": val}
            if o and can_inherit(o.get("goldKey"), labels[i]["attributeKey"], o.get("goldValue"), labels[i]["value"],
                                 val, old_pred.get(i), m):
                inh.append(dict(row, mark=m))
            else:
                a_rows.append(row)
        return a_rows, inh

    wrong, needs = mech_counts(items, prop, preds)
    held_wrong, held_needs = mech_counts(items, held, preds)
    a_rows, inh = split_needs(needs)
    b_rows, b_inh = split_needs(held_needs)
    ids8 = [r["id"][:8] for r in a_rows + inh + b_rows + b_inh]
    if len(set(ids8)) != len(ids8):
        raise SystemExit("SHORT_ID_COLLISION")
    parsed = [i for i in rgf if parse_c(preds[i])[0] != "malformed"]
    # report-only: the same without the check
    nc_wrong, nc_needs = mech_counts(items, rgf, preds)
    nc_ids8 = [i[:8] for (i, _, _, _) in nc_needs]
    prop_set = set(prop)
    misses = [i for i in gold_gf if i not in prop_set]
    nc_misses = [i for i in gold_gf if i not in set(rgf)]

    def anchor(i):
        return anchor_text_of(items[i]["messages"])
    ver_pred = sum(1 for i in parsed if verbatim(parse_c(preds[i])[3], anchor(i)))
    ver_gold = sum(1 for i in gold_gf if verbatim(labels[i]["value"], anchor(i)))
    cited_in = cited_out = 0
    for i in parsed:
        ev = parse_c(preds[i])[4]
        b = set(items[i]["bundleTurnIds"])
        cited_in += len(set(ev) & b)
        cited_out += len(set(ev) - b)
    tf = {}
    for r in tf_rows:
        i, k = r["itemId"], r["fold"]
        d = tf.setdefault(str(k), {"trainItems": 0, "parsed": 0, "keyMatch": 0, "exactValue": 0, "exactReferent": 0})
        st, key, ref, val, _ = parse_c(r["raw"])
        d["trainItems"] += 1
        if st != "malformed":
            d["parsed"] += 1
            d["keyMatch"] += int(key == labels[i]["attributeKey"])
            d["exactValue"] += int(val == labels[i]["value"])
            d["exactReferent"] += int(ref == labels[i]["referent"])
    ids72 = set(items)
    gold_ids = {"train": gold_gf, "eval": []}

    def old_side(item_path, pred_path):
        its = [dict(i, split="train") for i in S.jl(item_path) if i["itemId"] in ids72]
        pr = {r["itemId"]: r["raw"] for r in S.jl(pred_path) if r["itemId"] in ids72}
        o, _ = S.score_core(its, pr, gold_ids)
        return {"proposals": o["train"]["proposals"], "wrongMechanical": o["train"]["wrongMechanical"],
                "misses": o["train"]["misses"], "needsOwner": o["train"]["needsOwner"]}
    side = {"step3a": old_side(f"{A3}/items.jsonl", f"{A3}/pred.jsonl"),
            "step3aB": old_side(f"{A3B}/items.jsonl", f"{A3B}/pred.jsonl")}
    score = {
        "proposals": len(prop), "wrongMechanical": wrong, "wrongMechanicalTotal": sum(wrong.values()),
        "needsOwner": len(a_rows), "inherited": {"same": sum(1 for r in inh if r["mark"] == "같음"),
                                                 "different": sum(1 for r in inh if r["mark"] == "다름")},
        "held": len(held), "heldKeyMatching": len(held_needs), "heldMechanical": held_wrong, "misses": len(misses),
        "review": {"sectionA": [r["id"][:8] for r in a_rows], "sectionB": [r["id"][:8] for r in b_rows + b_inh],
                   "inheritedMarks": {r["id"][:8]: r["mark"] for r in inh}},
        "report": {
            "withoutCheck": {"proposals": len(rgf), "wrongMechanical": nc_wrong, "wrongMechanicalTotal": sum(nc_wrong.values()),
                             "needsOwnerIds": nc_ids8, "misses": len(nc_misses)},
            "checkerAccuracy": checker_accuracy(neg_rows, gold_chk),
            "checkerTop1IsLabelFirst": summarize_checker(chk_rows),
            "verbatimAnchorSpan": {"predicted": f"{ver_pred}/{len(parsed)}", "gold": f"{ver_gold}/{len(gold_gf)}"},
            "evidence": {"citedInBundle": cited_in, "citedOutsideBundle": cited_out},
            "trainFitPerFold": tf, "sideBySide": side,
            "confirmedWrongSideBySide": {"step3a": confirmed_wrong(f"{A3}/final.json"),
                                         "step3aB": confirmed_wrong(f"{A3B}/final.json")},
            "readerGeneralFactAmongGoldGeneralFact": f"{sum(1 for i in gold_gf if items[i]['readerLabel']=='general_fact')}/{len(gold_gf)}",
            "readerDeferredPassed": f"{sum(1 for i, it in items.items() if it['goldFamily']!='general_fact' and it['readerLabel']=='general_fact')}"},
    }
    wjson(f"{OUT}/score.json", score)
    row = lambda r, m="": f"| {r['id'][:8]} | {r['key']} | {cell(r['goldValue'])} | {cell(r['predValue'])} | {m} |"
    lines = ["# Step 3a-C owner review", "",
             "A 구역의 마지막 칸에 `같음`(예측 값이 새 gold와 같은 뜻) 또는 `다름`을 적는다. 표현 차이는 같음이다.", "",
             "## A. 판정이 필요한 제안", ""] + HEAD5 + [row(r) for r in a_rows]
    lines += ["", "## B. 보류된 제안 중 속성이 맞는 것 (report-only, 합격 판정에 안 들어감)", ""] + HEAD5
    lines += [row(r) for r in b_rows] + [row(r, r["mark"]) for r in b_inh]
    lines += ["", "## C. 물려받은 판정 (step 3a, gold 키·값 불변 + 예측 문자열 동일)", ""] + HEAD5
    lines += [row(r, r["mark"]) for r in inh]
    lines += ["", "## D. referent 비교 (report-only, 합격 판정에 안 들어감)", ""] + HEAD4
    lines += [f"| {r['id'][:8]} | {cell(r['goldReferent'])} | {cell(r['predReferent'])} |  |" for r in a_rows + inh]
    wtext(f"{OUT}/owner-review.md", "\n".join(lines) + "\n")
    print(json.dumps({k: v for k, v in score.items() if k != "report"} | {"sectionBRows": len(b_rows) + len(b_inh)}, sort_keys=True))


# --------------------------------------------------------------------------- finalize
def cmd_finalize(a):
    score = json.load(open(f"{OUT}/score.json"))
    review = read_review(open(a.review, encoding="utf-8").read())
    res = finalize_c(score, review)
    if res["unmarked"] or res["invalidMarks"] or res["missingRows"] or res["unexpectedRows"]:
        print(json.dumps({"error": "INCOMPLETE_REVIEW", "unmarked": res["unmarked"], "invalidMarks": res["invalidMarks"],
                          "missingRows": res["missingRows"], "unexpectedRows": res["unexpectedRows"]}))
        sys.exit(1)
    wjson(f"{OUT}/final.json", res)
    print(json.dumps(res, sort_keys=True))


# --------------------------------------------------------------------------- selftest
def cmd_selftest(_):
    def ok(c, m):
        if not c:
            raise AssertionError(m)
    # target serialization and key order
    t = make_target("preference", "R", "V", ["t1", "t2"])
    ok(t == '{"payload":{"attributeKey":"preference","subject":"USER","referent":"R","value":"V"},"evidenceTurnIds":["t1","t2"]}', "target")
    ok(make_target("possession", None, "한글", ["a"]) == '{"payload":{"attributeKey":"possession","subject":"USER","referent":null,"value":"한글"},"evidenceTurnIds":["a"]}', "target null/unicode")
    ok(list(json.loads(t)["payload"].keys()) == ["attributeKey", "subject", "referent", "value"], "payload key order")
    ok(target_evidence(["c", "a", "x"], ["a", "b", "c"], "b") == (["a", "c"], False), "evidence bundle order")
    ok(target_evidence(["x"], ["a", "b"], "b") == (["b"], True), "evidence fallback")
    # folds: determinism, no group split, ordering
    ids = [f"i{n:02d}" for n in range(12)]
    bund = {i: [f"t{n}"] for n, i in enumerate(ids)}
    bund["i01"] = ["t0", "t1"]            # i00-i01 share t0/t1
    bund["i02"] = ["t1", "t2"]            # i02 joins via t1
    bund["i05"] = ["t4"]                  # i04-i05 share t4 (same episode)
    epi = {i: "e1" for i in ids}
    epi["i11"] = "e2"
    bund["i11"] = ["t0"]                  # same turn id but other episode: not grouped
    f1, g1 = assign_folds(ids, bund, epi, 3)
    f2, g2 = assign_folds(list(reversed(ids)), bund, epi, 3)
    ok(f1 == f2 and g1 == g2, "fold determinism")
    ok(all(len({f1[i] for i in g}) == 1 for g in g1), "no group split")
    ok(g1[0] == ["i00", "i01", "i02"], "largest group first")
    ok(any("i11" in g and len(g) == 1 for g in g1), "other episode alone")
    ok(f1["i00"] == 0 and sorted(len(g) for g in g1)[-1] == 3, "largest group goes to fold 0")
    ok(sum(1 for i in ids if f1[i] == 0) >= 3 and max(sum(1 for i in ids if f1[i] == k) for k in range(3)) - min(
        sum(1 for i in ids if f1[i] == k) for k in range(3)) <= 3, "balance")
    # parse / classify
    good = '{"payload":{"attributeKey":"preference","subject":"USER","referent":null,"value":"v"},"evidenceTurnIds":["t"]}'
    ok(parse_c(good)[:4] == ("ok", "preference", None, "v"), "parse ok")
    ok(parse_c('{"payload":{"attrib')[0] == "malformed", "truncated")
    ok(parse_c('{"payload":{"attributeKey":"preference","subject":"USER","value":"v"},"evidenceTurnIds":[]}')[0] == "malformed", "no referent key")
    ok(parse_c(good.replace('"v"', "null"))[0] == "malformed", "null value")
    ok(parse_c(good.replace('"subject":"USER"', '"subject":"OTHER"'))[0] == "malformed", "subject not USER")
    ok(parse_c(good[:-1] + ',"x":1}')[0] == "malformed", "extra top-level key")
    ok(parse_c(good.replace('"value":"v"', '"value":"v","x":1'))[0] == "malformed", "extra payload key")
    ok(parse_c(good.replace('["t"]', '[1]'))[0] == "malformed" and parse_c(good.replace('["t"]', '"t"'))[0] == "malformed", "evidence ids")
    ok(parse_c(good.replace('"referent":null', '"referent":3'))[0] == "malformed", "referent type")
    ok(parse_c(good.replace('["t"]', '["t","zz"]'))[4] == ["t", "zz"], "evidence kept (outside-bundle is report-only)")
    ok(parse_c(good.replace("preference", "hobby"))[0] == "invalid_key", "invalid key")
    it = {"goldFamily": "general_fact", "goldKey": "preference"}
    ok(classify_c(it, good)[0] == "NEEDS_OWNER", "needs owner")
    ok(classify_c(it, good.replace("preference", "possession"))[0] == "key_mismatch", "key mismatch")
    ok(classify_c(it, good.replace("preference", "hobby"))[0] == "invalid_key", "invalid")
    ok(classify_c(it, "{")[0] == "malformed", "malformed")
    ok(classify_c({"goldFamily": "DEFERRED", "goldKey": None}, good)[0] == "gold_not_general_fact", "gold deferred")
    # checker input carries only attributeKey and value
    cu = json.loads(checker_user("preference", "값"))
    ok(list(cu.keys()) == ["attributeKey", "value"] and checker_user("k", "v") == '{"attributeKey":"k","value":"v"}', "checker input")
    ok(abs(p_self(-1.0, -1.0) - 0.5) < 1e-9 and p_self(0.0, -50.0) > 0.99 and p_self(-50.0, 0.0) < 0.01, "pSelf")
    # held items are not proposals; malformed cannot be checked and stays a proposal
    preds = {"a": good, "b": good, "c": "{", "d": good}
    prop, held, miss = decide(["a", "b", "c", "d", "z"], preds, {"a": LABEL_SELF, "b": LABEL_NOT})
    ok(prop == ["a", "c"] and held == ["b"] and miss == ["d"], "held excluded")
    # inheritance: equal old/new gold key and value + identical string + existing mark
    ok(can_inherit("k", "k", "g", "g", "x", "x", "같음") is True, "inherit same")
    ok(can_inherit("k", "k", "g", "g2", "x", "x", "같음") is False, "changed gold value")
    ok(can_inherit("k", "k2", "g", "g", "x", "x", "같음") is False and can_inherit(None, "k", "g", "g", "x", "x", "같음") is False, "gold key")
    ok(can_inherit("k", "k", "g", "g", "x", "y", "같음") is False and can_inherit("k", "k", "g", "g", "x", "x", "") is False
       and can_inherit("k", "k", "g", "g", "x", None, "같음") is False, "different string / no mark")
    # verbatim span, whitespace-normalized
    ok(verbatim("a  b", "x a\nb y") is True and verbatim("a c", "x a b y") is False and verbatim("", "x") is False, "verbatim")
    # review round trip and finalize boundary
    md = "\n".join(["## A. x", *HEAD5, "| a1 | k | g | pv | 같음 |", "| a2 | k | g | x\\|y | 다름 (설명) |",
                   "", "## B. y", *HEAD5, "| b1 | k | g | pv | 다름 |", "| b2 | k | g | pv |  |",
                   "", "## C. z", *HEAD5, "| c1 | k | g | pv | 같음 |",
                   "", "## D. r", *HEAD4, "| a1 | gr | pr | 같음 |", "| a2 | gr | pr |  |"])
    rv = read_review(md)
    ok(rv == {"A": {"a1": "같음", "a2": "다름"}, "B": {"b1": "다름", "b2": ""}, "C": {"c1": "같음"}, "D": {"a1": "같음", "a2": ""}}, "read_review")
    try:
        read_review("\n".join(["## A. x", *HEAD5, "| a1 | k | g | pv | 같음 |", "## B. y", *HEAD5, "| a1 | k | g | pv | 같음 |"]))
        ok(False, "duplicate id must abort")
    except SystemExit as e:
        ok("DUPLICATE_REVIEW_ID" in str(e), "duplicate id aborts")
    ok(read_neg_marks("\n".join(["| row | item | attributeKey | value | 판정 |", "| --- | --- | --- | --- | --- |",
                                 "| n001 | i1 | k | v | NOT |", "| n002 | i1 | k | w |  |"])) == {"n001": "NOT", "n002": ""}, "neg marks")

    def mkscore(n, mech, a_ids, inh):
        return {"proposals": n, "wrongMechanicalTotal": mech, "misses": 0,
                "review": {"sectionA": a_ids, "inheritedMarks": inh}}
    sA = lambda same, diff: {"A": {**{f"s{i}": "같음" for i in range(same)}, **{f"d{i}": "다름" for i in range(diff)}}, "B": {}, "C": {}, "D": {}}
    ids_a = lambda same, diff: [f"s{i}" for i in range(same)] + [f"d{i}" for i in range(diff)]
    ok(finalize_c(mkscore(20, 2, ids_a(16, 2), {}), sA(16, 2))["pass"] is True, "4/20 passes")
    ok(finalize_c(mkscore(20, 2, ids_a(15, 3), {}), sA(15, 3))["pass"] is False, "5/20 fails")
    ok(finalize_c(mkscore(19, 0, ids_a(19, 0), {}), sA(19, 0))["pass"] is False, "19 proposals fails")
    ok(finalize_c(mkscore(20, 0, ids_a(19, 0), {}), {"A": {**{f"s{i}": "같음" for i in range(18)}, "s18": ""}, "B": {}, "C": {}, "D": {}})["pass"] is False, "unmarked fails")
    r = finalize_c(mkscore(20, 2, ids_a(10, 1), {f"h{i}": "같음" for i in range(6)} | {"hd": "다름"}),
                   {"A": sA(10, 1)["A"], "B": {"b1": "다름", "b2": ""}, "C": {}, "D": {"x": "다름", "y": ""}})
    ok(r["train"]["ownerDifferent"] == 2 and r["train"]["wrong"] == 4 and r["pass"] is True and r["heldReportOnly"]["different"] == 1,
       "inherited + section A combine, B report-only")
    ok(r["referentReportOnly"] == {"rows": 2, "marked": 1, "same": 0, "different": 1}, "D report-only")
    # no-checker wrong rate: null while any mark is missing
    sc = mkscore(20, 2, ["a"], {"h": "다름"})
    sc["report"] = {"withoutCheck": {"proposals": 22, "wrongMechanicalTotal": 3, "needsOwnerIds": ["a", "h", "b"]}}
    r1 = finalize_c(sc, {"A": {"a": "같음"}, "B": {"b": ""}, "C": {}, "D": {}})
    ok(r1["withoutCheck"]["wrong"] is None and r1["withoutCheck"]["needsOwnerUnmarked"] == 1, "no-checker null with unmarked")
    r2 = finalize_c(sc, {"A": {"a": "같음"}, "B": {"b": "다름"}, "C": {}, "D": {}})
    ok(r2["withoutCheck"]["wrong"] == 3 + 2 and abs(r2["withoutCheck"]["wrongRate"] - 5 / 22) < 1e-9, "no-checker rate")
    # row verification (adapter / fold)
    its = {"x": {"fold": 1, "goldFamily": "general_fact"}, "y": {"fold": 2, "goldFamily": "DEFERRED"}}
    ok(verify_rows([{"itemId": "x", "fold": 1, "adapter": f"{OUT}/cv/f1"}], its, False) is None, "pred row ok")
    ok(verify_rows([{"itemId": "x", "fold": 1, "adapter": f"{OUT}/cv/f2"}], its, False) == "ROW_ADAPTER_MISMATCH", "adapter mismatch")
    ok(verify_rows([{"itemId": "x", "fold": 2, "adapter": f"{OUT}/cv/f2"}], its, False) == "PRED_ROW_FOLD", "fold mismatch")
    ok(verify_rows([{"itemId": "x", "fold": 1, "adapter": f"{OUT}/cv/f1"}], its, True) == "TRAINFIT_ROW_FOLD", "trainfit own fold")
    ok(verify_rows([{"itemId": "x", "fold": 3, "adapter": f"{OUT}/cv/f3"}], its, True) is None, "trainfit other fold")
    ok(verify_rows([{"itemId": "y", "fold": 3, "adapter": f"{OUT}/cv/f3"}], its, True) == "TRAINFIT_ROW_FOLD", "trainfit non-gf")
    ok(verify_rows([{"itemId": "x", "fold": 1, "adapter": f"{OUT}/cv/f1"}] * 2, its, False) == "ROW_DUPLICATE", "duplicate row")
    # checker accuracy report
    ca = checker_accuracy([{"ownerMark": "NOT", "label": "NOT"}, {"ownerMark": "NOT", "label": "SELF_CONTAINED"},
                           {"ownerMark": "SELF_CONTAINED", "label": "SELF_CONTAINED"}],
                          [{"label": "SELF_CONTAINED"}, {"label": "NOT"}])
    ok(ca["ownerMarkedNegatives"] == {"rows": 3, "ownerNot": 2, "ownerSelf": 1, "checkerNotOnOwnerNot": 1, "checkerSelfOnOwnerSelf": 1}
       and ca["goldPositives"] == {"selfContained": 1, "total": 2} and checker_accuracy(None, [])["ownerMarkedNegatives"] is None, "checker accuracy")
    # sequence log-probability on a tiny tensor (CPU)
    try:
        import torch
        rows = torch.tensor([[0.0, math.log(3.0), 0.0], [math.log(2.0), 0.0, 0.0]])
        want = math.log(3 / 5) + math.log(2 / 4)
        ok(abs(seq_logprob(rows, [1, 0]) - want) < 1e-6, "seq_logprob")
        seq_note = "seq_logprob ok"
    except ImportError:
        seq_note = "torch unavailable, seq_logprob skipped"
    # tokenizer checks (offline, tokenizer only)
    try:
        from transformers import AutoTokenizer
        tk = AutoTokenizer.from_pretrained(f"{ROOT}/models/Qwen3.5-4B")
    except Exception:
        tk = None
    tok_note = "tokenizer unavailable, token checks skipped"
    if tk is not None:
        m = [{"role": "system", "content": "S"}, {"role": "user", "content": "U"}]
        txt = render_checker(tk, m)
        ok(txt == "<|im_start|>system\nS<|im_end|>\n<|im_start|>user\nU<|im_end|>\n" + CHECKER_TAIL, "non-thinking render")
        ok(tk.apply_chat_template(m, tokenize=False, add_generation_prompt=True, enable_thinking=True).endswith("<|im_start|>assistant\n<think>\n"),
           "thinking render differs (kwarg honored)")
        merges = []
        for L in (LABEL_SELF, LABEL_NOT):
            p, l, same = label_ids(tk, txt, L)
            ok(l[-1] == tk.convert_tokens_to_ids(END_TOKEN) and p + l == tk(txt + L + END_TOKEN, add_special_tokens=False).input_ids,
               "no merge across the prompt/label boundary")
            merges.append(not same)
        ok(tk(LABEL_SELF + END_TOKEN, add_special_tokens=False).input_ids[0] != tk(LABEL_NOT + END_TOKEN, add_special_tokens=False).input_ids[0],
           "first tokens differ")
        tok_note = f"tokenizer ok; template tail {CHECKER_TAIL!r}; boundary merges {merges}"

        class NoKw:                       # a template function that rejects the kwarg must fail loudly
            def apply_chat_template(self, *a, **k):
                raise TypeError("unexpected kwarg")
        try:
            render_checker(NoKw(), m)
            ok(False, "must raise")
        except SystemExit as e:
            ok("UNSUPPORTED" in str(e), "kwarg unsupported fails")

        class WrongTail:                  # a template that silently ignores the kwarg is caught by the tail assertion
            def apply_chat_template(self, *a, **k):
                return "<|im_start|>assistant\n<think>\n"
        try:
            render_checker(WrongTail(), m)
            ok(False, "must raise")
        except SystemExit as e:
            ok("TAIL" in str(e), "tail assertion")
    print(json.dumps({"selftest": "ok", "tokenizer": tok_note, "seq": seq_note}))


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("build").set_defaults(fn=cmd_build)
    t = sub.add_parser("train")
    t.add_argument("--fold", required=True, choices=[str(k) for k in range(NFOLDS)])
    t.set_defaults(fn=cmd_train)
    q = sub.add_parser("predict")
    q.add_argument("--fold", type=int, default=None)
    q.add_argument("--resume", action="store_true")
    q.set_defaults(fn=cmd_predict)
    sub.add_parser("check").set_defaults(fn=cmd_check)
    sub.add_parser("negatives").set_defaults(fn=cmd_negatives)
    g = sub.add_parser("check-gold")
    g.add_argument("--review", required=True)
    g.set_defaults(fn=cmd_check_gold)
    sub.add_parser("score").set_defaults(fn=cmd_score)
    f = sub.add_parser("finalize")
    f.add_argument("--review", required=True)
    f.set_defaults(fn=cmd_finalize)
    sub.add_parser("selftest").set_defaults(fn=cmd_selftest)
    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
