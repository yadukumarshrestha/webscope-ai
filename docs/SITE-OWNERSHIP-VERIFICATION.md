# Site ownership verification

WebScope requires an explicit proof of domain control before future recurring crawls or automated site reports are enabled.

## DNS TXT challenge

When a workspace registers a website, WebScope creates a random verification token and displays a DNS TXT record:

- Record name: `_webscope-verify.example.com` (use the exact hostname shown in the dashboard).
- Record value: `webscope-verification=<token>`.
- Record type: `TXT`.

Add this record in the authoritative DNS provider for the registered hostname. Return to WebScope and choose **Verify DNS record**. The API checks the TXT record using Cloudflare's fixed DNS-over-HTTPS resolver. It does not fetch the website, alter DNS, or change any customer-hosted content.

The endpoint is limited to one lookup per site per minute. A successful match stores `verification_status=verified` and `verified_at` in D1. A missing record returns a pending result; resolver failures return an error rather than being interpreted as a missing record.

## Roles

- Owners and admins can generate a replacement challenge for older site records.
- Owners, admins and analysts can run a verification check.
- Viewers can see verification status but cannot change it.

## Limits

- DNS verification proves control over the hostname's DNS zone; it does not prove that every URL path is healthy or that Google has indexed the website.
- DNS propagation may take time. Retry after the record appears in public DNS.
- Verification is not yet used to enable a live crawler; crawler SSRF/egress protections, quotas and robots handling remain separate release gates.
- No changes are made to website content, CMS, Admin panels, files or databases.
