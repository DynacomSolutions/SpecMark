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

Use the canonical HTTPS origin in production. Mount the trusted Linux `tailscaled` LocalAPI Unix socket directly and read-only. The mount protects the filesystem. Tailscale authorises LocalAPI writes from Unix socket peer credentials. The worker must have read-only LocalAPI access. Root, the daemon's own UID and the configured operator can have write access. [Tailscale socket permissions](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/ipnserver/server.go#L324-L355) · [Peer credential rules](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/ipnauth/ipnauth.go#L166-L208)

When `NODE_ENV=production` and Tailscale access is enabled, the worker sends `HEAD /localapi/v0/check-prefs` before it opens either listener. The request uses the LocalAPI host `local-tailscaled.sock` and the same socket and two-second deadline as WhoIs. Startup requires HTTP `403` with a `Tailscale-Version` header. The LocalAPI adds that header after validating the host, origin and referrer. [Tailscale LocalAPI request handling](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/localapi/localapi.go#L245-L306)

The endpoint checks write permission first. It returns `403` for read-only access and `405` for write access with `HEAD`. Both branches return before the daemon reads or checks preferences. The probe sends no request body and records no response values. A missing socket, timeout or any other response prevents startup. [Tailscale preference check](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/localapi/localapi.go#L1060-L1081) · [Go HTTP `HEAD` handling](https://github.com/golang/go/blob/go1.26.0/src/net/http/server.go#L376-L383)

This startup check relies on the internal LocalAPI behaviour verified in Tailscale v1.96.5 and v1.106.7. Verify the handler contract when upgrading the daemon. SpecMark still calls WhoIs for each protected request. [Tailscale v1.96.5 preference check](https://github.com/tailscale/tailscale/blob/v1.96.5/ipn/localapi/localapi.go#L1008-L1029) · [LocalAPI versioning](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/localapi/localapi.go#L309-L321)

Give `SPECMARK_TAILSCALE_TRUSTED_PROXIES` only the immediate host-network gateway IPs or tightly scoped CNI gateway CIDRs. The gateway must append the real TCP peer as the final address in one `X-Forwarded-For` header. Keep the app service inaccessible from other network paths and retain the TCP peer at the edge.

Set `SPECMARK_TAILSCALE_TAILNET` to the exact MagicDNS suffix in authorised node names. WhoIs must identify a user-owned device with the client IP assigned directly to that device. SpecMark rejects tagged, service and shared nodes.

List every infrastructure NAT or tunnel source address in `SPECMARK_TAILSCALE_EXCLUDED_IPS` as comma-separated IPv4 or IPv6 addresses. SpecMark rejects these addresses before WhoIs, including addresses assigned to untagged nodes. Set `SPECMARK_TAILSCALE_USERS` to a comma-separated list of permitted login names to restrict access further.

Omit unused optional settings. Setting any Tailscale variable requires the socket, trusted proxies, tailnet and canonical origin. Missing or invalid required settings prevent startup.
