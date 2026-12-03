#!/usr/bin/env python3
"""Measure one child via wait4, with a time cap and optional sampled GPU usage."""
import argparse,json,os,re,signal,subprocess,time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--timeout',type=int,default=600);p.add_argument('--gpu-monitor',action='store_true');p.add_argument('output',type=Path);p.add_argument('command',nargs=argparse.REMAINDER);a=p.parse_args()
if not a.command:p.error('missing command')
if Path(a.command[0]).name=='llama-mtmd-cli':
 try: template=a.command[a.command.index('--chat-template')+1]
 except (ValueError,IndexError):p.error('Unlimited-SVG requires --chat-template deepseek-ocr')
 if template!='deepseek-ocr':p.error('Unlimited-SVG requires --chat-template deepseek-ocr')
a.output.mkdir(parents=True,exist_ok=False);start=time.perf_counter();samples=[];monitor_errors=[]
with (a.output/'stdout.txt').open('wb') as out,(a.output/'stderr.txt').open('wb') as err,(a.output/'stderr.txt').open('rb') as err_reader:
 process=subprocess.Popen(a.command,stdout=out,stderr=err);timed_out=False;next_sample=start;unexpected_cpu_fallback=False;stderr_tail=b''
 while True:
  pid,status,usage=os.wait4(process.pid,os.WNOHANG)
  if pid:break
  if Path(a.command[0]).name=='llama-mtmd-cli':
   stderr_data=stderr_tail+err_reader.read();stderr_tail=stderr_data[-4096:]
   if b'falling back to CPU' in stderr_data or b'mmproj graph uses unsupported operators by the backend' in stderr_data:
    unexpected_cpu_fallback=True
    try:os.kill(process.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    pid,status,usage=os.wait4(process.pid,0);break
  now=time.perf_counter()
  if now-start>a.timeout:
   timed_out=True;os.kill(process.pid,signal.SIGKILL);pid,status,usage=os.wait4(process.pid,0);break
  if a.gpu_monitor and now>=next_sample:
   try:
    gpu=subprocess.run(['nvidia-smi','--query-compute-apps=pid,used_memory','--format=csv,noheader,nounits'],capture_output=True,text=True,timeout=5,check=True)
    for line in gpu.stdout.splitlines():
     fields=[x.strip() for x in line.split(',')]
     if len(fields)==2 and fields[0].isdigit() and int(fields[0])==process.pid and fields[1].isdigit():samples.append({'elapsed_seconds':time.perf_counter()-start,'mib':int(fields[1])})
   except (OSError,subprocess.SubprocessError) as exc:
    if not monitor_errors:monitor_errors.append(str(exc))
   next_sample=time.perf_counter()+.5
  time.sleep(.01)
 process.returncode=os.waitstatus_to_exitcode(status)
report={'command':a.command,'elapsed_seconds':time.perf_counter()-start,'exit_code':process.returncode,'timed_out':timed_out,'child_peak_rss_kib':usage.ru_maxrss,'child_user_seconds':usage.ru_utime,'child_system_seconds':usage.ru_stime,'gpu_sample_peak_mib':max((s['mib'] for s in samples),default=None),'gpu_samples':samples,'gpu_monitor_errors':monitor_errors,'note':'wait4 RSS is the child maximum resident set, not proportional memory. Per-process GPU memory is sampled and may miss short peaks.'}
if Path(a.command[0]).name=='llama-mtmd-cli':
 from audit_output import audit
 report['svg_audit']=audit((a.output/'stdout.txt').read_text(encoding='utf8',errors='replace'))
 stderr=(a.output/'stderr.txt').read_text(encoding='utf8',errors='replace')
 report['unexpected_cpu_fallback']=unexpected_cpu_fallback or 'falling back to CPU' in stderr or 'mmproj graph uses unsupported operators by the backend' in stderr
 stop=re.search(r'generation stopped: (\w+), sampled tokens: (\d+), token limit: (\d+)',stderr)
 if stop:
  report['generation']={'stop_reason':stop[1],'sampled_tokens':int(stop[2]),'token_limit':int(stop[3])}
(a.output/'resources.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k!='gpu_samples'}))
if timed_out or process.returncode!=0 or report.get('unexpected_cpu_fallback',False) or (report.get('svg_audit') is not None and not report['svg_audit']['valid']):raise SystemExit(1)
