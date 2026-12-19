import sys, json
sys.path.insert(0, "/Users/haoming/.hermes/plugins/hub")
import hub_core as h
Q = [
 ("where did the debugger stop when I was stepping through the hex-decoding program for the security project", "mb8a459f2", "20260827_141736_4b20dfbf"),
 ("I wanted to get rid of a bunch of newsletter mailing lists", "m3c1c33ba", "20260705_173239_8db937ab"),
 ("the experiment fusing text recognition guidance into image latents", "mcfeb9139", "20260628_231108_2753a1e1"),
 ("how long is the presentation for the first linguistics project and what sound-system topics must it cover", "mf91dbcab", "20261011_182030_293832aa"),
 ("did we find a paper about chain of visual abstractions", "m3c1c33ba", "20260705_173239_8db937ab"),
 ("is the nearest-neighbour interview question an official OpenAI problem", "mb8a459f2", "20260827_141736_4b20dfbf"),
 ("how many notes are in my paper notebook", "m3ae8bf03", None),
 ("lora adapter run with qwen vision language model finished", "m2a505a58", "20260629_211111_c44703"),
 ("data science ethics discussion about how measurements change the thing measured", "ma0867228", "20260921_170442_22e5b15f"),
 ("how big was the monkey king game install on the mac", "m3c1c33ba", "20260705_173239_8db937ab"),
 ("did the reverse mirror model finish training", "m2bd6879f", "20260628_210647_7151b90c"),
 ("subtract function added to the calculator file by a worker", "m159c7f85", None),
 ("commute options to the page mill road office", "m3c1c33ba", "20260705_173239_8db937ab"),
 ("cs 161 project 1 checkoff sign up requirement", "ma6756cff", "20261005_132047_02b5e1fb"),
 ("when and where do I meet my hackathon teammate", "m3bf1587f", "local-b5b7b99c1e9783ada07411417d5ab23220208f6f95172c6d5d77b7430404ef3e"),
 ("what hardware are we using for the tide app demo", "m7f128061", "local-76039a9bc3daeb76df6fef1f47c0675c92b4ced996a0933ef2e18d2739173932"),
]
r_hit = k_hit = 0
ranks = []
for q, short, sid in Q:
    rec = h.recall(q, limit=5)
    rmem = [m["memory"].split("#")[0] for m in rec.get("memories", [])]
    ks = h.run("search", query=q, limit=5)
    kids = [x["id"] for x in ks.get("hits", [])]
    rank = rmem.index(short) + 1 if short in rmem else 0
    ranks.append(rank)
    rh = short in rmem
    kh = bool(sid) and sid in kids
    r_hit += rh; k_hit += kh
    print(f"{'R' if rh else '-'}{'K' if kh else '-'}  {q[:70]}")
print("hit@1", sum(r == 1 for r in ranks), "hit@3", sum(0 < r <= 3 for r in ranks), "MRR", round(sum(1 / r for r in ranks if r) / len(ranks), 3))
print(f"recall@5 memory layer: {r_hit}/{len(Q)}   keyword hub (sessions only): {k_hit}/{len(Q)}")
