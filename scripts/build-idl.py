"""Assemble the Anchor IDL from `cargo test __anchor_private_print_idl` output.

Same merge rules as `anchor idl build`, but runs on stable Rust (no nightly download needed).
Usage: python3 scripts/build-idl.py <raw_log> <out_json>
"""
import json, re, sys

raw = open(sys.argv[1]).read()
sections = re.findall(r"--- IDL begin (\w+) ---\n(.*?)\n--- IDL end \1 ---", raw, re.S)
idl, events, types_extra, errors, address = None, [], [], None, None
for kind, body in sections:
    if kind == "program":
        idl = json.loads(body)
    elif kind == "address":
        address = re.sub(r"[^1-9A-HJ-NP-Za-km-z]", "", body)
    elif kind == "event":
        e = json.loads(body)
        events.append(e["event"])
        types_extra.extend(e.get("types", []))
    elif kind == "errors":
        errors = json.loads(body)
assert idl is not None, "no program section"
idl["address"] = address or idl.get("address")
if events:
    idl["events"] = sorted(events, key=lambda e: e["name"])
if errors:
    idl["errors"] = errors
names = {t["name"] for t in idl.get("types", [])}
for t in types_extra:
    if t["name"] not in names:
        idl.setdefault("types", []).append(t)
        names.add(t["name"])
idl["types"] = sorted(idl.get("types", []), key=lambda t: t["name"])
# Like the Anchor CLI: shorten fully-qualified paths ("oath::state::Market" -> "Market").
text = re.sub(r'"(?:[A-Za-z_][A-Za-z0-9_]*::)+([A-Za-z_][A-Za-z0-9_]*)"', r'"\1"', json.dumps(idl, indent=2))
idl = json.loads(text)
json.dump(idl, open(sys.argv[2], "w"), indent=2)
print(f"{len(idl['instructions'])} instructions, {len(idl.get('accounts', []))} accounts, "
      f"{len(idl.get('events', []))} events, {len(idl.get('errors', []))} errors, {len(idl['types'])} types")
