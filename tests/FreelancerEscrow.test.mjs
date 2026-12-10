import assert from 'node:assert/strict';
import { ZeroAddress, ZeroHash, toQuantity } from 'ethers';
import { scenario as run, digest, ast } from './fixture.mjs';

run('T-01','Funded deployment','Client deploys with 100 wei.','Read all roles, deposit, phase, work boundary and deployment log.','Funded, initial deadline at block time + 604800 and zero digest.',async f=>{
  const e=await f.deploy();
  const r=await e.deploymentTransaction().wait();
  const d=BigInt((await f.p.getBlock(r.blockNumber)).timestamp)+604800n;
  assert.deepEqual([await e.client(),await e.worker(),await e.arbiter()],[f.c.address,f.w.address,f.a.address]);
  assert.deepEqual([await e.state(),await e.deposit(),await e.workDeadline(),await e.phaseDeadline(),await e.evidenceHash()],[0n,100n,d,d,ZeroHash]);
  assert.deepEqual(f.decoded(r,'Funded'),[f.c.address,f.w.address,f.a.address,100n,d]);
});

run('T-02','Approval and worker withdrawal','100 wei funded.','submit(file digest), approve(), worker withdraw().','100 wei gas-adjusted worker gain, all credits and escrow balance zero.',async f=>{
  const e=await f.deploy(); await f.submit(e);
  assert.equal(await e.evidenceHash(),digest);
  await f.settlement(e,e.approve(),0,f.c,100n);
  await f.payout(e,f.w,100n);
  assert.equal(await f.balance(e.target),0n);
});

for (const [id,award] of [['T-03',100n],['T-04',0n],['T-05',60n]]) {
  run(id,'Arbitration award of '+award+' wei','100 wei funded.','Worker submits, client disputes, arbiter resolves '+award+' wei. Each credited party withdraws.','Awards sum to 100 wei and each withdrawal clears its credit.',async f=>{
    const e=await f.deploy(); await f.dispute(e);
    await f.settlement(e,e.connect(f.a).resolve(award),1,f.a,award);
    if (award>0n) await f.payout(e,f.w,award);
    if (award<100n) await f.payout(e,f.c,100n-award);
    assert.equal(await f.balance(e.target),0n);
  });
}
for(const [id,phase,path,award] of [['T-06',0,2,0n],['T-07',1,3,100n],['T-08',2,4,50n]]){
  run(id,'Permissionless timeout in phase '+phase,'100 wei funded.','Enter phase '+phase+', mine at phaseDeadline, outsider calls timeout; withdraw outstanding awards.','Timeout resolution '+path+', worker receives '+award+' wei, client receives remainder.',async f=>{
    const e=await f.deploy();
    if(phase===1) await f.submit(e);
    if(phase===2) await f.dispute(e);
    await f.time(await e.phaseDeadline());
    await f.settlement(e,e.connect(f.o).timeout(),path,f.o,award);
    if(award) await f.payout(e,f.w,award);
    if(award<100n) await f.payout(e,f.c,100n-award);
  });
}
for(const [id,name] of [['T-09','ZeroDeposit'],['T-10','InvalidRoleAddress'],['T-11','OverlappingRoles']]){
  run(id,'Constructor rejects '+name,'Client, worker and arbiter available; no escrow yet.','Simulate deployment for each invalid parameter combination.','Custom error '+name+' on each deployment.',async f=>{
    const c=f.c.address,w=f.w.address,a=f.a.address;
    const cases=name==='ZeroDeposit'?[[w,a,0n]]:name==='InvalidRoleAddress'?[[ZeroAddress,a,1n],[w,ZeroAddress,1n]]:[[c,a,1n],[w,c,1n],[w,w,1n]];
    for(const [worker,arbiter,value] of cases){
      const req=await f.factory.getDeployTransaction(worker,arbiter,{value});
      await f.rejects(f.p.call({...req,from:c}),name);
    }
  });
}

run('T-12','Role matrix','100 wei funded.','Simulate submit, approve, dispute and resolve from all three incorrect accounts at their active phase.','All twelve calls return UnauthorizedCaller; snapshots match.',async f=>{
  const e=await f.deploy();
  const check=async (name,args,signers)=>{
    const before=await f.observe(e);
    for(const s of signers) await f.rejects(e.connect(s)[name].staticCall(...args),'UnauthorizedCaller');
    assert.deepEqual(await f.observe(e),before);
  };
  await check('submit',[digest],[f.c,f.a,f.o]); await f.submit(e);
  for(const name of ['approve','dispute']) await check(name,[],[f.w,f.a,f.o]);
  await f.tx(e.dispute());
  await check('resolve',[0n],[f.c,f.w,f.o]);
});

run('T-13','Missing delivery digest','Funded with 100 wei.','Worker submits bytes32(0).','ZeroEvidenceHash.',async f=>{
  const e=await f.deploy(); await f.rejects(e.connect(f.w).submit.staticCall(ZeroHash),'ZeroEvidenceHash');
});
run('T-14','Excessive arbitration award','Disputed deposit of 100 wei.','Arbiter calls resolve(101).','ExcessiveAward(101,100).',async f=>{
  const e=await f.deploy(); await f.dispute(e); await f.rejects(e.connect(f.a).resolve.staticCall(101n),'ExcessiveAward',[101n,100n]);
});
run('T-15','Early timeout','Fresh 100 wei commission.','Outsider calls timeout in each active phase before its boundary.','DeadlineNotReached in all three phases.',async f=>{
  const e=await f.deploy();
  for(const phase of [0,1,2]){
    if(phase===1) await f.submit(e);
    if(phase===2) await f.tx(e.dispute());
    await f.rejects(e.connect(f.o).timeout.staticCall(),'DeadlineNotReached');
  }
});
run('T-16','Phase requirements','Funded with 100 wei.','Try approve/dispute in Funded, resolve before dispute, submit after delivery and settlement.','InvalidState contains current phase.',async f=>{
  const e=await f.deploy(); const arb=e.connect(f.a),worker=e.connect(f.w);
  for(const promise of [()=>e.approve.staticCall(),()=>e.dispute.staticCall(),()=>arb.resolve.staticCall(0)]) await f.rejects(promise(),'InvalidState',[0n]);
  await f.submit(e); await f.rejects(arb.resolve.staticCall(0),'InvalidState',[1n]);
  await f.rejects(worker.submit.staticCall(digest),'InvalidState',[1n]); await f.tx(e.dispute());
  await f.rejects(worker.submit.staticCall(digest),'InvalidState',[2n]); await f.tx(arb.resolve(0));
  await f.rejects(worker.submit.staticCall(digest),'InvalidState',[3n]);
});
run('T-17','Repeated decisions','Two independent 100 wei commissions.','Repeat submit, approve and resolve. Dispute or time out after approval.','InvalidState on repeated calls; settled credits remain stable.',async f=>{
  const e=await f.deploy(); await f.submit(e);
  await f.rejects(e.connect(f.w).submit.staticCall(digest),'InvalidState',[1n]); await f.tx(e.approve());
  const before=await f.observe(e);
  for(const name of ['approve','dispute','timeout']) await f.rejects(e[name].staticCall(),'InvalidState',[3n]);
  assert.deepEqual(await f.observe(e),before);
  const b=await f.deploy(); await f.dispute(b); await f.tx(b.connect(f.a).resolve(12));
  const snapshot=await f.observe(b); await f.rejects(b.connect(f.a).resolve.staticCall(12),'InvalidState',[3n]);
  assert.deepEqual(await f.observe(b),snapshot);
});
run('T-18','Empty or previously claimed credit','100 wei approval.','Try outsider, client and worker after worker payout.','EmptyCredit for each account.',async f=>{
  const e=await f.deploy(); await f.submit(e); await f.tx(e.approve());
  for(const s of [f.o,f.c]) await f.rejects(e.connect(s).withdraw.staticCall(),'EmptyCredit');
  await f.payout(e,f.w,100n); await f.rejects(e.connect(f.w).withdraw.staticCall(),'EmptyCredit');
});
run('T-19','Unsolicited Ether transfer','Funded with 100 wei.','Client sends 1 wei with empty calldata.','Transfer reverts; escrow still holds 100 wei.',async f=>{
  const e=await f.deploy(); await f.rejects(f.c.sendTransaction({to:e.target,value:1n}),'plain transfer');
  assert.equal(await f.balance(e.target),100n);
});

const phaseActions=[
  [['submit','w',[digest]]],
  [['approve','c',[]],['dispute','c',[]]],
  [['resolve','a',[42n]]]
];
for(const [phase,actions] of phaseActions.entries()){
  run('T-'+(20+phase),'Exact boundary of phase '+phase,'Fresh 100 wei escrow for every call and timestamp.','Mine at d-1, d and d+1; test active actions and outsider timeout independently.','Active action succeeds exclusively before d; timeout succeeds at d and later.',async f=>{
    for(const offset of [-1n,0n,1n]) for(const [name,who,args] of [...actions,['timeout','o',[]]]){
      const e=await f.deploy();
      if(phase===1) await f.submit(e);
      if(phase===2) await f.dispute(e);
      const d=await e.phaseDeadline(); await f.time(d+offset);
      const method=e.connect(f[who])[name];
      if((name==='timeout')===(offset>=0n)){
        const r=await f.tx(method(...args));
        assert.equal(BigInt((await f.p.getBlock(r.blockNumber)).timestamp),d+offset);
        f.note({name,offset,postState:await e.state(),receiptStatus:r.status});
        assert.equal(await e.state(),name==='submit'?1n:name==='dispute'?2n:3n);
      } else await f.rejects(method.staticCall(...args),name==='timeout'?'DeadlineNotReached':'DeadlineExpired',[d,d+offset]);
    }
  });
}
run('T-23','One wei minimum','Two 1 wei deployments.','Approve first; expire arbitration on second. Withdraw from each.','Worker gets 1 on approval, client gets 1 on arbitration expiry.',async f=>{
  const e=await f.deploy(1n); await f.submit(e); await f.tx(e.approve()); await f.payout(e,f.w,1n);
  const b=await f.deploy(1n); await f.dispute(b); await f.time(await b.phaseDeadline());
  await f.settlement(b,b.connect(f.o).timeout(),4,f.o,0n);
  await f.rejects(b.connect(f.w).withdraw.staticCall(),'EmptyCredit'); await f.payout(b,f.c,1n);
});
run('T-24','Odd wei split','Deposit 1000000000000000001 wei.','Expire arbitration, then withdraw both shares.','Worker receives 500000000000000000 wei and client one wei more. Zero dust.',async f=>{
  const half=500000000000000000n,e=await f.deploy(2n*half+1n);
  await f.dispute(e); await f.time(await e.phaseDeadline());
  await f.settlement(e,e.connect(f.o).timeout(),4,f.o,half);
  await f.payout(e,f.w,half); await f.payout(e,f.c,half+1n); assert.equal(await f.balance(e.target),0n);
});

run('T-25','Withdrawal guard and callback observations','An observing receiver is the worker on a 100 wei commission.','Inspect compiled withdrawal modifiers; approve and pay the observer; read its callback observations and receipt log order.','nonReentrant attached, credit zero and state Settled at callback, Withdrawn first.',async f=>{
  const fn=ast.nodes.find(n=>n.name==='FreelancerEscrow').nodes.find(n=>n.name==='withdraw');
  const modifiers=fn.modifiers.map(m=>m.modifierName.name); assert.deepEqual(modifiers,['nonReentrant']);
  const r=await f.receiver('ObservingReceiver'),e=await f.deploy(100n,r.target);
  await f.tx(r.submit(e.target,digest)); await f.tx(e.approve());
  const receipt=await f.tx(r.collect(e.target));
  assert.deepEqual(receipt.logs.map(log=>log.address),[e.target,r.target]);
  const credit=await r.observedCredit(),state=await r.observedState();
  f.note({modifiers,creditAtCallback:credit,stateAtCallback:state,received:await f.balance(r.target)});
  assert.deepEqual([credit,state,await f.balance(r.target)],[0n,3n,100n]);
});
run('T-26','Recipient rejection and isolation','Rejecting receiver is worker on a 100 wei commission.','Arbitrate 60/40; simulate and mine rejected payment, then client withdraws.','TransferFailed, failed receipt has zero logs, worker credit remains 60, client receives 40.',async f=>{
  const r=await f.receiver('RejectingReceiver'),e=await f.deploy(100n,r.target);
  await f.tx(r.submit(e.target,digest)); await f.tx(e.dispute()); await f.tx(e.connect(f.a).resolve(60));
  await f.rejects(r.collect.staticCall(e.target),'TransferFailed');
  const before=await f.observe(e); const broadcast=await r.collect(e.target,{gasLimit:200000});
  await assert.rejects(broadcast.wait(),err=>{
    f.note({receiptStatus:err.receipt.status,logs:err.receipt.logs.length});
    return err.receipt.status===0 && err.receipt.logs.length===0;
  });
  assert.deepEqual(await f.observe(e),before); await f.payout(e,f.c,40n);
  assert.equal(await e.credit(r.target),60n); assert.equal(await f.balance(e.target),60n);
});
run('T-27','Surplus-independent deposit accounting','Three 100 wei deployments with an extra 9 wei assigned via local balance fixture.','Check conservation after funding, surplus, delivery, dispute, settlement and each withdrawal across approval, arbitration and arbitration timeout.','Unallocated deposit + both credits + withdrawals equals 100; forced-balance model leaves surplus 9.',async f=>{
  for(const path of ['approval','arbitrate','expiry']){
    const e=await f.deploy(); let withdrawn=0n,surplus=0n;
    const check=async()=>{
      const s=await f.observe(e);
      const unallocated=s.state===3n?0n:await e.deposit();
      f.note({path,...s,unallocated,withdrawn,surplus});
      assert.equal(unallocated+s.clientCredit+s.workerCredit+withdrawn,100n);
      assert.equal(s.balanceWei,100n+surplus-withdrawn);
    };
    await check(); await f.rpc('evm_setAccountBalance',[e.target,toQuantity(109)]); surplus=9n; await check();
    await f.submit(e); await check();
    if(path==='approval') await f.tx(e.approve());
    else {
      await f.tx(e.dispute()); await check();
      if(path==='arbitrate') await f.tx(e.connect(f.a).resolve(60));
      else { await f.time(await e.phaseDeadline()); await f.tx(e.connect(f.o).timeout()); }
    }
    await check();
    for(const signer of [f.w,f.c]){
      const owed=await e.credit(signer.address);
      if(owed){await f.payout(e,signer,owed); withdrawn+=owed; await check();}
    }
  }
});
run('T-28','Phase length anchored to transition block','100 wei funded.','Advance one day before submit and two days before dispute. Inspect both deadlines.','Review is 259200 s from submit; arbitration is 604800 s from dispute.',async f=>{
  const e=await f.deploy(); const work=await e.workDeadline();
  const s=work-6n*86400n; await f.time(s); await f.submit(e); assert.equal(await e.phaseDeadline(),s+259200n);
  const d=s+172800n; await f.time(d); await f.tx(e.dispute()); assert.equal(await e.phaseDeadline(),d+604800n);
  assert.equal(await e.workDeadline(),work); f.note({workDeadline:work,arbitrationDeadline:await e.phaseDeadline()});
});
