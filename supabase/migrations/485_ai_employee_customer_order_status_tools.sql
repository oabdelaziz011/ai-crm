-- Forward-only seed: customer order status Q&A tools for AI Employees.
-- Implementations already exist in lib/ai-tool-router (sales_order_agent) and were
-- never seeded into tool_definitions (unlike cancellation tools in 479).
-- Ownership: company_id + conversation/customer phone verification; fail-closed.
-- Required permissions match TOOL_REGISTRY: tools.execute + orders.view.
-- Idempotent upsert on key.

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  (
    'list_customer_orders',
    'List Customer Orders',
    'List this customer''s sales orders with current backend statuses (ownership verified by phone/conversation). Use for status questions. Never invent orders or statuses.',
    'sales', '1.0.0', true,
    '["tools.execute","orders.view"]'::jsonb,
    '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb,
    '{"type":"object","properties":{"customerPhone":{"type":"string"},"orderNumber":{"type":"string"}}}'::jsonb,
    '{"type":"object","properties":{"success":{"type":"boolean"},"code":{"type":"string"},"orders":{"type":"array"},"reason":{"type":"string"}}}'::jsonb,
    15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb
  ),
  (
    'get_customer_order_status',
    'Get Customer Order Status',
    'Get the current status of one owned sales order from backend data. Use when the customer asks about a specific order. Never invent status.',
    'sales', '1.0.0', true,
    '["tools.execute","orders.view"]'::jsonb,
    '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb,
    '{"type":"object","properties":{"orderId":{"type":"string"},"orderNumber":{"type":"string"},"customerPhone":{"type":"string"}}}'::jsonb,
    '{"type":"object","properties":{"success":{"type":"boolean"},"code":{"type":"string"},"order":{"type":"object"},"orders":{"type":"array"},"reason":{"type":"string"}}}'::jsonb,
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
