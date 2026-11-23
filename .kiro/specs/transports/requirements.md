# Requirements: transports

## Introduction
Adapters that move frames between devices. Priority: token (copy/paste) first. QR and LAN must be supported by the same interface.

## Requirements
1. All transports SHALL implement `Transport` (send frame, async-iterate received frames, close).
2. WHEN using the token transport THEN a user SHALL be able to copy a token on one device and paste it on the other to complete a sync (priority 1).
3. WHEN using the QR transport THEN frames SHALL be rendered as a looping animated QR sequence and decoded from camera input in any order (priority 2).
4. WHEN using the LAN transport THEN frames SHALL travel over a WebRTC data channel or WebSocket, with connection setup data exchangeable through a token or QR (priority 3).
5. Transports SHALL NOT import from `@seance/core`.
6. An in-memory loopback transport SHALL exist for tests and demos.
