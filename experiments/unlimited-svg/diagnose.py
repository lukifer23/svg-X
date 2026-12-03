#!/usr/bin/env python3
"""Collect transparent evidence about conversion failures; do not infer causation."""
import json,re
from pathlib import Path
from audit_output import audit
root=Path('artifacts/unlimited-svg')
cases={'bf16_local_circle':root/'local/bf16-circle-cpu/stdout.txt','bf16_local_bicycle':root/'local/bf16-bicycle-cpu/stdout.txt','iq4_cpu_circle':root/'local/iq4-circle-cpu/stdout.txt','iq4_gpu_circle':root/'local/iq4-circle-hybrid/stdout.txt','iq4_gpu_bicycle':root/'local/iq4-bicycle-hybrid/stdout.txt','iq4_gpu_bicycle_penalty_8192':root/'local/iq4-bicycle-penalty-8192/stdout.txt','iq4_gpu_patent':root/'local/iq4-patent-hybrid/stdout.txt','iq4_gpu_shapes':root/'local/iq4-shapes-hybrid/stdout.txt','demo_bf16_circle':root/'remote/red-circle/model-output.txt','q2_cpu_circle':root/'local/q2-circle-cpu/stdout.txt','q2_gpu_circle':root/'local/q2-circle-hybrid/stdout.txt','q2_gpu_jpeg_circle':root/'local/q2-circle-demo-prep/stdout.txt','q2_gpu_shapes':root/'local/q2-shapes-hybrid/stdout.txt','q2_gpu_bicycle':root/'local/q2-bicycle-hybrid/stdout.txt','q2_gpu_patent':root/'local/q2-patent-hybrid/stdout.txt','q2_gpu_patent_penalty':root/'local/q2-patent-penalty/stdout.txt'}
result={}
for name,file in cases.items():
 if not file.exists():continue
 text=file.read_text(errors='replace');match=re.search(r'<svg\b[^>]*>',text,re.I)
 result[name]={'structural_audit':audit(text),'root_tag':match.group()[:300] if match else None,'raw_bytes':file.stat().st_size,'longest_repeated_512_tokens':max((len(x.split()) for x in re.findall(r'(?:\b512\s+){10,}',text)),default=0)}
report={'cases':result,'interpretation':['Q2 raw CPU and GPU outputs both contain an invalid width; the evaluator did not introduce it.','The public BF16 demo produced structurally complete SVG for the same original circle. JPEG preprocessing was approximated for a separate local run; runtime, backend and exact implementation still differ.','On the circle, local BF16 GGUF and derived Q2 used the same CPU runtime, image, projector and generation settings: BF16 was valid and Q2 was invalid. The quant representation or its execution path therefore matters for this case; this does not distinguish quantization error from a quantized kernel defect.','The 1.1 repetition-penalty trial removed the observed long run of 512 values but remained incomplete at 4096 tokens; this does not prove all repetition is gone.', 'GPU vision allocation crash and benchmark shutdown crash have separate reproduced framework causes and fixes.']}
print(json.dumps(report,indent=2))
