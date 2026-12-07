// The only RPC methods the safety watcher door lets through to the watch node.
// This is the whole watchtower RPC module of fnn v0.10.1 (crates/fiber-lib/src/rpc/watchtower.rs
// at tag v0.10.1, and DOCS/api-reference/dev-tooling/watchtower.mdx). Newer fnn versions add
// more methods; add them here only when the watch node itself is upgraded.
export const WATCHTOWER_METHODS = new Set([
  'create_watch_channel',
  'remove_watch_channel',
  'update_revocation',
  'update_pending_remote_settlement',
  'update_local_settlement',
  'create_preimage',
  'remove_preimage',
]);
