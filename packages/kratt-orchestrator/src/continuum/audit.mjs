import { seal,publicReason } from './contracts.mjs';
export async function auditContinuumArchive(archive){
  try{
    const {state,headHash}=await archive.read();
    return seal({schema:'3xt-continuum-audit/v1',verdict:'LOCAL_JOURNAL_INTEGRITY_VERIFIED',
      head_hash:headHash,records:state.sequence,bundles:state.bundles.size,acknowledged:state.acks.size,
      pending:state.bundles.size-state.acks.size,source_reverified:false,remote_delivery_verified:false});
  }catch(error){
    return seal({schema:'3xt-continuum-audit/v1',verdict:'DENY',reason:publicReason(error),
      source_reverified:false,remote_delivery_verified:false});
  }
}
