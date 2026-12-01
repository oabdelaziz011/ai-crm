-- Forward-only product lookup tool registry seed for Production recovery.
-- Context: historical migration 414 was never recorded on Production (gap 421→447),
-- while catalog_products already has price_tax_mode/tax_percent/aliases.
-- Do NOT replay historical 414 into schema_migrations. Tip is already past 483.
-- Idempotent upsert on tool_definitions.key (same pattern as 414 / 479).
-- Text-only tools: no image URLs, cost, margin, or stock in tool contracts.

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  (
    'search_products',
    'Search Products',
    'Search the company''s active product catalog. Read-only. Never includes photo links, cost, margin, or stock. When the result is exactly one product and imageCount is greater than zero, the channel sends that product''s photos after the text. Do not promise photos for a list of products.',
    'products', '1.0.0', true,
    '["tools.execute","products.view"]'::jsonb,
    '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb,
    '{"type":"object","properties":{"query":{"type":"string"},"categoryId":{"type":"string"},"limit":{"type":"number"}}}'::jsonb,
    '{"type":"object","properties":{"success":{"type":"boolean"},"found":{"type":"boolean"},"resultCount":{"type":"number"},"truncated":{"type":"boolean"},"products":{"type":"array"}}}'::jsonb,
    15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb
  ),
  (
    'get_product_details',
    'Get Product Details',
    'Return customer-facing details for up to 3 active company products by id. Read-only. Never includes photo links, cost, margin, or stock. The channel sends photos only when exactly one product is returned and imageCount is greater than zero.',
    'products', '1.0.0', true,
    '["tools.execute","products.view"]'::jsonb,
    '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb,
    '{"type":"object","properties":{"productIds":{"type":"array"}},"required":["productIds"]}'::jsonb,
    '{"type":"object","properties":{"success":{"type":"boolean"},"found":{"type":"boolean"},"products":{"type":"array"},"notFoundIds":{"type":"array"}}}'::jsonb,
    15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb
  )
on conflict (key) do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  category = excluded.category,
  is_enabled = excluded.is_enabled,
  required_permissions = excluded.required_permissions,
  supported_states = excluded.supported_states,
  input_schema = excluded.input_schema,
  output_schema = excluded.output_schema,
  timeout_ms = excluded.timeout_ms,
  retry_policy = excluded.retry_policy,
  updated_at = now();
