# Tailscale access

SpecMark can require login-free Tailscale access for every application route. Health and readiness probes remain available without identity checks. Metrics remain available on the separate metrics listener, when configured.

Set the Tailscale variables and `SPECMARK_ORIGIN` to enable the guard. `SPECMARK_ORIGIN` supplies the canonical HTTPS host in production.

```text
SPECMARK_TAILSCALE_SOCKET=/var/run/tailscale/tailscaled.sock
SPECMARK_TAILSCALE_TRUSTED_PROXIES=10.42.0.0/31,10.42.1.0/31
SPECMARK_TAILSCALE_TAILNET=example.tailnet.invalid
```

`SPECMARK_TAILSCALE_SOCKET` is a read-only Tailscale LocalAPI Unix socket. The application calls only the local WhoIs endpoint. `SPECMARK_TAILSCALE_TRUSTED_PROXIES` lists the exact gateway addresses or CIDRs that may connect to SpecMark. Keep this list limited to the host-network edge gateway. `SPECMARK_TAILSCALE_TAILNET` is the DNS suffix used by the authorised Tailscale nodes.

The gateway must append the client address as the only `X-Forwarded-For` value. SpecMark rejects missing, multiple, malformed, or untrusted proxy addresses. It then resolves that address through Tailscale WhoIs and accepts only an untagged user node in the configured tailnet. Set `SPECMARK_TAILSCALE_USERS` to a comma-separated allowlist of login names when the deployment needs a narrower set of users.

The three Tailscale variables must be present together. `SPECMARK_ORIGIN` is also required when the guard is enabled. Partial configuration fails during startup. Keep the socket read-only and do not expose the LocalAPI over TCP.
