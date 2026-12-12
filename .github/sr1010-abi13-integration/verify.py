import json,sys
from pathlib import Path
log=Path(sys.argv[1]);rows=[json.loads(l) for l in log.read_text().splitlines() if l.startswith('{')]
failed=[r for r in rows if r.get('Action')=='fail'];assert not failed,failed
passed=[r for r in rows if r.get('Action')=='pass' and r.get('Test')]
required=['TestSR1010BackgroundFileProviderChangesSameSelectedNameAndEndpoint','TestSR1010PilotScopeExcludesDynamicAndImplicitPaths','TestSR1010ParsedStaticSOCKS5Scope','TestSR1010PublicationRefusalLeavesRealObjectsUnchanged','TestSR1010PublicationNoopAndStaleGroup','TestSR1010PublicationWaitsForObservedWrite','TestSR1010ConnectedIdentityAndGeneration','TestSR1010ParsedSelectorConnectedCreator','TestSR1010ReceiptExactWriteOnce','TestSR1010ReceiptNeverDirectOrFallback','TestSR1010SOCKSShortWireWriteNotSuccess']
for name in required:assert any(r.get('Test')==name for r in passed),'Missing pass: '+name
summary={'required_tests':len(required),'passed_test_and_subtest_events':len(passed),'failed_events':len(failed),'native_kernel_tested':False,'hardware_tested':False}
log.with_suffix('.summary.json').write_text(json.dumps(summary,indent=2)+'\n');print(json.dumps(summary))
