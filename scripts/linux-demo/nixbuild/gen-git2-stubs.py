import re, glob, sys
syms = set(open('/tmp/git2-syms.txt').read().split())
# concatenate all git2 headers
text = ""
for f in glob.glob('/usr/include/git2.h') + [f for f in glob.glob('/usr/include/git2/**/*.h', recursive=True) if 'deprecated' not in f]:
    text += open(f, errors='ignore').read() + "\n"
# join multi-line: collapse so each GIT_EXTERN(...)...; is on one logical line
text = re.sub(r'\s+', ' ', text)
# find all GIT_EXTERN(RET) NAME(ARGS);
decls = re.findall(r'GIT_EXTERN\(\s*(.*?)\s*\)\s*(git_[a-z0-9_]+)\s*\((.*?)\)\s*;', text)
found = {}
for ret, name, args in decls:
    if name in syms and name not in found:
        found[name] = (ret, args)
out = ['#include <git2.h>', '#include <git2/sys/odb_backend.h>', '/* auto-generated fail-at-runtime stubs (#139): git2 not used for local nix-build */']
missing = []
for s in sorted(syms):
    if s not in found: missing.append(s); continue
    ret, args = found[s]
    args = args.strip() or 'void'
    body = '{}' if ret.strip() == 'void' else '{ return 0; }'
    out.append(f'{ret} {s}({args}) {body}')
open('/home/vbvntv/nixdeps/git2-stubs.c','w').write('\n'.join(out)+'\n')
print(f"stubs generated: {len(found)}/{len(syms)}; missing: {len(missing)}")
if missing: print("MISSING:", ' '.join(missing[:15]))
