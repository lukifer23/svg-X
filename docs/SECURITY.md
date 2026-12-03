# Security and network behavior

## Filesystem boundary

The preload exposes narrow operations. The main process stores a canonical directory path behind each opaque grant. Batch enumeration, reads, writes, and folder opening require a matching grant type. Batch reads require a regular file whose resolved path is directly within the granted root.

Electron batch inputs are extension allowlisted, limited to 50 MB and 100 million decoded pixels, and decoded with fail-on-error behavior. The reader compares the opened file to its initial metadata, uses no-follow opening where available, bounds the read from the file handle, and sends the validated bytes to the decoder. Text exports are limited to 25 MB. Each batch binds its input and output grants to one cancellable run. Electron stages output and preferentially publishes with a no-clobber hard link. Its exclusive-copy path preserves collision safety but can expose a file while it is being written.

Qt batch converts locally and publishes a completed staging file through a no-clobber hard link. An unsupported output filesystem returns an error. Qt does not expose the desktop filesystem or batch interface to LAN clients.

## Renderer boundary

Electron uses context isolation, renderer sandboxing, no Node integration, top-frame sender validation for IPC, exact parsed-origin navigation checks, and denied in-app popup creation. Browser permission checks and requests are denied by default. Only credential-free HTTPS links may be handed to the operating system; HTTP, file, custom-scheme, and credential-bearing URLs are rejected.

The browser entry point carries a restrictive Content Security Policy. The packaged same-origin server also sends CSP, opener/resource isolation, no-referrer, no-sniff, and permission-policy headers. Module workers and local blob/data image previews are explicitly allowed; objects, forms, framing, and third-party scripts are not.

The conversion preview displays the generated SVG through an image element
with a local blob URL. Source view displays the same markup as text.

Native export formats are allowlisted (`svg`, `eps`, `dxf`, and `json`). Unknown values are rejected rather than silently treated as SVG.

## LAN mode

Electron LAN hosting requires `SVGX_LAN=1`. Qt has a **LAN sharing** control. Both serve static application files, `/api/health`, and `/api/network-info`; conversion inputs stay in the client browser. The servers attempt dual-stack binding with IPv4 support on IPv4-only hosts. Discovery omits scoped and link-local IPv6 addresses. Qt bounds request size, concurrent connections, and read time while sharing is enabled. On a trusted LAN, allow incoming connections only on the intended private network profile.

Report vulnerabilities privately through GitHub security reporting. Do not include private images, filesystem paths, or exploit payloads in public issues.
