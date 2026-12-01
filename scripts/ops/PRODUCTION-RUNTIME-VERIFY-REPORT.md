# ValueOR — Production Runtime Verification

**Overall schema/runtime:** **PASS**  
**Deployment:** **BLOCKED** on Contabo public web-chat HTTP routes (404) — separate from DB repair  

**UTC:** 2026-11-19T00:02:27.966Z  
**Mark:** `vor-rtv-mwmsd1ln`  
**Company:** `2d27f7fb-c15e-4d60-84e9-1793f36f2172`  
**Cleanup:** PASS

## Feature rollup

| Feature | Status |
|---------|--------|
| 1. Supabase connectivity + authentication | **PASS** |
| 2. Website Builder CRUD | **PASS** |
| 3. Public website resolve by slug | **PASS** |
| 4. Web Chat widget resolve + session (RPC) | **PASS** |
| 5. Web Chat submission flow (RPC) | **PASS** |
| 6. Catalog tax mode / percent / aliases | **PASS** |
| 7. RLS anon vs authenticated | **PASS** |
| 8. Regression WhatsApp/IG/Messenger/Email/CRM/Tickets | **PASS** |
| Live API public web-chat routes (deployment) | **FAIL** |

## Deployment blockers (not schema)

- **deploy_public_web_chat_routes**: Contabo api.valueor.org returns 404 for /api/public/web-chat/* while schema/service_role RPCs may PASS. Deploy API build that mounts public-web-chat router.

## Gate details

| Gate | Status | Detail |
|------|--------|--------|
| `1a_db_connectivity` | PASS | db=postgres |
| `1b_auth_settings` | PASS | http=200 |
| `1c_anon_rest_client` | PASS | http=401 |
| `1d_service_role_rest` | PASS | rows=5 |
| `company_pick` | PASS | id=2d27f7fb-c15e-4d60-84e9-1793f36f2172 |
| `1e_feature_overrides_enabled` | PASS | page=true chat=true |
| `2_website_builder_crud_authenticated` | PASS | page=4cd5e6d4-3d27-407e-bd74-fb3a04b3107c |
| `2b_website_builder_service_path` | PASS | auth path supplied page |
| `3_public_website_resolve` | PASS | keys=chat,name,slug,content,gallery,branding,headline,location,sections,services,bookingPath,description |
| `3b_public_resolve_missing_slug` | PASS | http=200 |
| `4_web_chat_widget_available` | PASS | widget=b5d96ada-021f-4a54-b1e1-2bb0c9781fe9 available=true |
| `4b_web_chat_resolve_widget` | PASS | widget_id=b5d96ada-021f-4a54-b1e1-2bb0c9781fe9 |
| `4c_web_chat_resolve_anon_denied` | PASS | http=401 |
| `4d_web_chat_create_session` | PASS | session=daa616be-c2dd-4ca2-a63b-703b040b3033 |
| `5_web_chat_submission_flow` | PASS | ensure=200 claim=200 complete=204 fallback=200 submission=f46ef862-f4e1-4880-bd9d-e4449c7b9f8f |
| `4e_live_api_web_chat_routes` | FAIL | widget=404 session=404 |
| `6_catalog_tax_aliases_runtime` | PASS | product=2537f4b6-8016-4565-b95f-bb25db37f27d |
| `6b_catalog_unspecified_tax_mode` | PASS | mode=unspecified |
| `6c_website_public_products_rpc` | PASS | rows=0 |
| `7a_anon_denied_web_presence_pages` | PASS | http=401 anon_select=false |
| `7b_anon_denied_web_chat_widgets` | PASS | http=401 |
| `7c_authenticated_read_page` | PASS | n=1 |
| `8_regression_channels_crm_tickets` | PASS | {"447":"whatsapp_connection_lifecycle","leads":95,"providers":{"meta":5,"stub":1,"email":38,"generic.email":2,"generic.web_chat":1,"valueor.web_widget":1},"email_related_exists":true,"conversation_channels":{"email":197,"web_chat":274,"what |
| `cleanup_disposable_records` | PASS | mark=vor-rtv-mwmsd1ln |
