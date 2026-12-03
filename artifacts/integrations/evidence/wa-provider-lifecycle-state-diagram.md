# WhatsApp Provider Lifecycle — state diagram (local)

```mermaid
stateDiagram-v2
  [*] --> disconnected
  disconnected --> connecting: Connect_start
  connecting --> connected: Validate_ok
  connecting --> failed: Validate_fail
  failed --> connecting: Retry_connect
  connected --> active: Activate_atomic
  active --> connected: Activate_other_provider
  active --> disconnecting: Disconnect
  connected --> disconnecting: Disconnect
  disconnecting --> disconnected: Session_cleared
  connected --> expired: Token_or_session_expired
  active --> expired: Token_or_session_expired
  expired --> connecting: Reconnect
```

Routing key remains `company_whatsapp_active_provider.provider` ∈ `{meta_cloud, evolution_api, none}`.

Connection methods (metadata only): `evolution_qr`, `meta_cloud_api`, `meta_coexistence`.
