---
name: Production traffic attribution
description: Limits of using production request addresses to identify independent tool users.
---

Do not treat distinct logged IPs as distinct users, or their countries as users' locations.

**Why:** A production geolocation investigation found sampled logged client addresses belonged to Google hosting infrastructure, while first forwarded addresses pointed to different networks. This is runtime evidence that cannot be established from the configured hop count alone.

**How to apply:** Verify the actual trusted proxy chain before changing proxy trust or using addresses for attribution. The first forwarded address is only a candidate until that boundary is verified. Country, network and self-reported user-agent names do not establish identity; avoid retaining raw visitor addresses in memory.
