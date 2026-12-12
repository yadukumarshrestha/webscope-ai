# Research, GEO/AEO, Approvals and Evidence Agents

## Keyword Lab

- Add keywords manually per website and workspace.
- Save language, notes, source type and a heuristic search-intent label.
- Search volume and difficulty remain null/not available unless a separately configured data provider supplies verified measurements.
- The intent classifier is a heuristic; it is not a measured SERP intent result.

API:
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/keywords`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/keywords`

## Public competitor registry

A workspace analyst can register public competitor domains for a target site. The API normalizes the URL, rejects local/private-looking host forms and credentials, and stores only the public hostname and label. This is a registry, not a claim that the competitor site has been crawled or benchmarked.

API:
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/competitors`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/competitors`

Automated competitor crawling, ranking comparisons, backlink intelligence and content-gap analysis remain future modules.

## GEO / AEO observations

Users can record a prompt, the answer-engine platform, whether the target brand/site was observed, not observed or not tested, an optional excerpt and an optional HTTPS evidence URL. Each entry is marked as a manual sample. A sample does not establish a global ranking, a universal answer-engine visibility score, or an objective share-of-voice metric.

API:
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/visibility-observations`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/visibility-observations`

The UI explicitly labels these as manual observations. Platform availability, personalization, region, language, prompt wording and sampling date can all change results.

## Approval Center

Recommendations contain a title, category, priority, supporting evidence and explanatory text. The initial state is `draft`; users with edit permission can submit drafts to `pending_approval`. Only workspace owners/admins can approve or reject a pending recommendation. Every transition is stored in `approval_events`.

API:
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/recommendations`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/recommendations`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/recommendations/:recommendationId/submit`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/recommendations/:recommendationId/review`

Approval only records a decision inside WebScope. It does not write to a CMS, website, Admin panel, customer database, DNS or production deployment. Applying a patch remains a separate manual operation outside this release.

## Ten evidence-agent modules

The API advertises ten logical task modules:

1. GSC Intelligence
2. Technical SEO
3. Keyword Research
4. Competitor Intelligence
5. GEO Intelligence
6. AEO Studio
7. Content Intelligence
8. Indexing Intelligence
9. Browser Research
10. SEO Strategy

At this stage these are deterministic evidence aggregators over saved WebScope records. They do not call an LLM, do not run as ten permanently active services, and do not invent missing metrics. They return `needs_data` when required evidence is unavailable; indexing output is explicitly labelled not measured unless Search Console inspection data exists.

API:
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/agents`
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/agents/:agentKey/run`
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/agents/runs`

Workspace limit: maximum 40 agent runs in a rolling 24-hour period. The current execution is synchronous; a durable asynchronous queue, worker orchestration, cancellation, model routing and notification integrations remain future work.

## Remaining production work

- Add a keyword-volume provider only after its source, plan, quota, terms and data freshness are verified.
- Add public competitor crawl comparison with separate explicit opt-in and provider quotas.
- Implement a tested region/language/prompt sampling protocol for GEO/AEO and preserve screenshots/evidence URLs where lawful.
- Add actual Google URL Inspection API reads before measuring page indexing state.
- Add per-user and workspace-wide quotas, immutable audit logs, invitations, export/deletion, broader retention and an independent security assessment.
