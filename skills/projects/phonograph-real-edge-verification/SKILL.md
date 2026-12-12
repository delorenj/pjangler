---
name: phonograph-real-edge-verification
description: "Use for Caddy patient edges. Prove real socket boundaries."
---

# Real Caddy edge verification

- Use an owned worktree and official pinned Caddy binary in profile scratch; verify committed SHA256/SHA512 against the official HTTPS release, identifying published checksums as consistency rather than independent signing.
- Proxy a real Phonograph App/AuthStore/RoomManager through real Caddy with explicitly synthetic fake speech; never equate fake MT captions with covered-provider acceptance.
- Exercise both deployment/ACME and local-PKI render branches with actual caddy validate; use explicit trusted roots, never TLS verification bypass.
- Identify serving edge through its process-owned listening sockets and peer certificate fingerprint matched to Caddy storage; absent Cloudflare headers alone prove nothing.
- Reject original escaped-path ambiguity before routing and probe raw traversal/Host/forwarded headers without client URL normalization. Keep private mTLS plus app bearer separate and pin browser URLs independently.
- Disable HTTP operational/error log namespace as well as access logging: forced upstream failure otherwise serializes token-bearing requests. Scan complete success/refusal HTTP/WS and forced-502 logs using unique synthetic content and credential markers.
- Close aiohttp runner as well as its accept socket before upstream-down probes; reverse-proxy keepalives survive site.stop().
- Treat unknown view HTML 200 as existing welcome-page behavior; assert deleted room management/view WSS denial rather than invent a 404 page contract.
- Reject template delimiters in user path values before sequential substitution, atomically preserve prior rendered config on refusal, and replace fetched binaries through private tempfiles so stale destination symlinks are never followed.
- Make CI fetch the pinned binary into runner scratch before the normal suite; an opt-in local skip is not acceptance and must not silently weaken CI.
- Keep local source proof distinct from unrun public ACME, cross-host VPC/firewall isolation, service install, vault recovery, staging promotion and patient authorization gates. Preserve separate demo tunnel; patient rollback fails closed rather than restoring an uncovered tunnel.
