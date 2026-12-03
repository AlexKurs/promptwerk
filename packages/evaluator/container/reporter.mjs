// Runs in the trusted parent test-runner process, never imported by model code.
export default async function* reporter(source) {
  const result={tests:0,passed:0,failed:0,cancelled:0,skipped:0,todo:0,lineCoverage:null,branchCoverage:null};
  let actualCases=0;
  for await(const event of source){
    // With no registered tests Node reports the file itself as one passing test.
    // Do not mistake that wrapper for a nonempty suite.
    if((event.type==='test:pass'||event.type==='test:fail')&&event.data.name!=='/input/suite.test.ts'&&event.data.details?.type!=='suite')actualCases++;
    if(event.type==='test:summary'){
      const c=event.data.counts;
      if(c){result.tests=c.tests;result.passed=c.passed;result.failed=c.failed;result.cancelled=c.cancelled;result.skipped=c.skipped;result.todo=c.todo;}
    }
    if(event.type==='test:coverage'){
      const f=event.data.summary.files.find(f=>f.path==='/input/target.ts');
      if(f){result.lineCoverage=f.totalLineCount?f.coveredLineCount/f.totalLineCount:null;result.branchCoverage=f.totalBranchCount?f.coveredBranchCount/f.totalBranchCount:null;}
    }
  }
  if(actualCases===0){result.tests=0;result.passed=0;result.failed=0;result.cancelled=0;result.skipped=0;result.todo=0;}
  yield JSON.stringify(result)+'\n';
}
