import { poolFor } from './inference-fixture.mjs';
import { hostFor } from './candidate-fixture.mjs';
import { createCandidateReceiptService } from '../../src/omega/candidate-receipt.mjs';
process.once('message',async ({schema,data,hash,proof})=>{
  const reader = poolFor(schema);
  try {
    const current=hostFor(data,reader);
    const archive={...current,issuerSourceSha:data.p.assurance.issuerSourceSha};
    const service=createCandidateReceiptService({reader,archive,current});
    process.send(await service.verify(hash,proof));
  } finally { await reader.end(); }
});
