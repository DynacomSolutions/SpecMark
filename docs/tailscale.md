# Tailscale access

SpecMark can require Tailscale identity for application pages, assets and API requests without a separate sign-in. The application provides minimal GET and HEAD probes at `/healthz` and `/readyz`. Set `SPECMARK_METRICS_PORT` to serve metrics on a separate listener.

Set these values to enable access. All values shown here are examples.

```text
SPECMARK_ORIGIN=https://bench.example
SPECMARK_TAILSCALE_SOCKET=/var/run/tailscale/tailscaled.sock
SPECMARK_TAILSCALE_TRUSTED_PROXIES=192.0.2.0/31,192.0.2.8
SPECMARK_TAILSCALE_TAILNET=tail-example.ts.net
SPECMARK_TAILSCALE_EXCLUDED_IPS=100.64.0.10,fd7a:115c:a1e0::10
```

Use the canonical HTTPS origin in production. Mount the Tailscale LocalAPI Unix socket read-only. SpecMark uses only the local WhoIs endpoint.

Give `SPECMARK_TAILSCALE_TRUSTED_PROXIES` only the immediate host-network gateway IPs or tightly scoped CNI gateway CIDRs. The gateway must append the real TCP peer as the final address in one `X-Forwarded-For` header. Keep the app service inaccessible from other network paths and retain the TCP peer at the edge.

Set `SPECMARK_TAILSCALE_TAILNET` to the exact MagicDNS suffix in authorised node names. WhoIs must identify a user-owned device with the client IP assigned directly to that device. SpecMark rejects tagged, service and shared nodes.

List every infrastructure NAT or tunnel source address in `SPECMARK_TAILSCALE_EXCLUDED_IPS` as comma-separated IPv4 or IPv6 addresses. SpecMark rejects these addresses before WhoIs, including addresses assigned to untagged nodes. Set `SPECMARK_TAILSCALE_USERS` to a comma-separated list of permitted login names to restrict access further.

Omit unused optional settings. Setting any Tailscale variable requires the socket, trusted proxies, tailnet and canonical origin. Missing or invalid required settings prevent startup.
