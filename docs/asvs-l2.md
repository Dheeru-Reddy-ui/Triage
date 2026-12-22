# ASVS Level 2 review

[OWASP ASVS 5.0.0 English CSV](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv) supplies the normative wording for each ID. This checklist includes all 253 Level 1 and 2 requirements. Evidence pointers identify where to start. Unchecked items require a recorded test result or a justified applicability decision before sign-off.

## V1 Encoding and Sanitization

API Zod schemas and DB query builders. Review each rendering context.

- [ ] V1.1.1 (L2) Encoding and Sanitization Architecture
- [ ] V1.1.2 (L2) Encoding and Sanitization Architecture
- [ ] V1.2.1 (L1) Injection Prevention
- [ ] V1.2.2 (L1) Injection Prevention
- [ ] V1.2.3 (L1) Injection Prevention
- [ ] V1.2.4 (L1) Injection Prevention
- [ ] V1.2.5 (L1) Injection Prevention
- [ ] V1.2.6 (L2) Injection Prevention
- [ ] V1.2.7 (L2) Injection Prevention
- [ ] V1.2.8 (L2) Injection Prevention
- [ ] V1.2.9 (L2) Injection Prevention
- [ ] V1.3.1 (L1) Sanitization
- [ ] V1.3.2 (L1) Sanitization
- [ ] V1.3.3 (L2) Sanitization
- [ ] V1.3.4 (L2) Sanitization
- [ ] V1.3.5 (L2) Sanitization
- [ ] V1.3.6 (L2) Sanitization
- [ ] V1.3.7 (L2) Sanitization
- [ ] V1.3.8 (L2) Sanitization
- [ ] V1.3.9 (L2) Sanitization
- [ ] V1.3.10 (L2) Sanitization
- [ ] V1.3.11 (L2) Sanitization
- [ ] V1.4.1 (L2) Memory, String, and Unmanaged Code
- [ ] V1.4.2 (L2) Memory, String, and Unmanaged Code
- [ ] V1.4.3 (L2) Memory, String, and Unmanaged Code
- [ ] V1.5.1 (L1) Safe Deserialization
- [ ] V1.5.2 (L2) Safe Deserialization

## V2 Validation and Business Logic

Queue batch checks, transactional admission and role enforcement. Check business invariants.

- [ ] V2.1.1 (L1) Validation and Business Logic Documentation
- [ ] V2.1.2 (L2) Validation and Business Logic Documentation
- [ ] V2.1.3 (L2) Validation and Business Logic Documentation
- [ ] V2.2.1 (L1) Input Validation
- [ ] V2.2.2 (L1) Input Validation
- [ ] V2.2.3 (L2) Input Validation
- [ ] V2.3.1 (L1) Business Logic Security
- [ ] V2.3.2 (L2) Business Logic Security
- [ ] V2.3.3 (L2) Business Logic Security
- [ ] V2.3.4 (L2) Business Logic Security
- [ ] V2.4.1 (L2) Anti-automation

## V3 Web Frontend Security

Web proxy CSP, cookie origin checks and Playwright. Review external scripts and browser storage.

- [ ] V3.2.1 (L1) Unintended Content Interpretation
- [ ] V3.2.2 (L1) Unintended Content Interpretation
- [ ] V3.3.1 (L1) Cookie Setup
- [ ] V3.3.2 (L2) Cookie Setup
- [ ] V3.3.3 (L2) Cookie Setup
- [ ] V3.3.4 (L2) Cookie Setup
- [ ] V3.4.1 (L1) Browser Security Mechanism Headers
- [ ] V3.4.2 (L1) Browser Security Mechanism Headers
- [ ] V3.4.3 (L2) Browser Security Mechanism Headers
- [ ] V3.4.4 (L2) Browser Security Mechanism Headers
- [ ] V3.4.5 (L2) Browser Security Mechanism Headers
- [ ] V3.4.6 (L2) Browser Security Mechanism Headers
- [ ] V3.5.1 (L1) Browser Origin Separation
- [ ] V3.5.2 (L1) Browser Origin Separation
- [ ] V3.5.3 (L1) Browser Origin Separation
- [ ] V3.5.4 (L2) Browser Origin Separation
- [ ] V3.5.5 (L2) Browser Origin Separation
- [ ] V3.7.1 (L2) Other Browser Security Considerations
- [ ] V3.7.2 (L2) Other Browser Security Considerations

## V4 API and Web Service

API platform, OpenAPI contracts and webhook address pinning. Check each proxy boundary.

- [ ] V4.1.1 (L1) Generic Web Service Security
- [ ] V4.1.2 (L2) Generic Web Service Security
- [ ] V4.1.3 (L2) Generic Web Service Security
- [ ] V4.2.1 (L2) HTTP Message Structure Validation
- [ ] V4.3.1 (L2) GraphQL
- [ ] V4.3.2 (L2) GraphQL
- [ ] V4.4.1 (L1) WebSocket
- [ ] V4.4.2 (L2) WebSocket
- [ ] V4.4.3 (L2) WebSocket
- [ ] V4.4.4 (L2) WebSocket

## V5 File Handling

Inspect ingest archive limits and upload storage.

- [ ] V5.1.1 (L2) File Handling Documentation
- [ ] V5.2.1 (L1) File Upload and Content
- [ ] V5.2.2 (L1) File Upload and Content
- [ ] V5.2.3 (L2) File Upload and Content
- [ ] V5.3.1 (L1) File Storage
- [ ] V5.3.2 (L1) File Storage
- [ ] V5.4.1 (L2) File Download
- [ ] V5.4.2 (L2) File Download
- [ ] V5.4.3 (L2) File Download

## V6 Authentication

Account, MFA and passkey tests. Verify production identity settings.

- [ ] V6.1.1 (L1) Authentication Documentation
- [ ] V6.1.2 (L2) Authentication Documentation
- [ ] V6.1.3 (L2) Authentication Documentation
- [ ] V6.2.1 (L1) Password Security
- [ ] V6.2.2 (L1) Password Security
- [ ] V6.2.3 (L1) Password Security
- [ ] V6.2.4 (L1) Password Security
- [ ] V6.2.5 (L1) Password Security
- [ ] V6.2.6 (L1) Password Security
- [ ] V6.2.7 (L1) Password Security
- [ ] V6.2.8 (L1) Password Security
- [ ] V6.2.9 (L2) Password Security
- [ ] V6.2.10 (L2) Password Security
- [ ] V6.2.11 (L2) Password Security
- [ ] V6.2.12 (L2) Password Security
- [ ] V6.3.1 (L1) General Authentication Security
- [ ] V6.3.2 (L1) General Authentication Security
- [ ] V6.3.3 (L2) General Authentication Security
- [ ] V6.3.4 (L2) General Authentication Security
- [ ] V6.4.1 (L1) Authentication Factor Lifecycle and Recovery
- [ ] V6.4.2 (L1) Authentication Factor Lifecycle and Recovery
- [ ] V6.4.3 (L2) Authentication Factor Lifecycle and Recovery
- [ ] V6.4.4 (L2) Authentication Factor Lifecycle and Recovery
- [ ] V6.5.1 (L2) General Multi-factor authentication requirements
- [ ] V6.5.2 (L2) General Multi-factor authentication requirements
- [ ] V6.5.3 (L2) General Multi-factor authentication requirements
- [ ] V6.5.4 (L2) General Multi-factor authentication requirements
- [ ] V6.5.5 (L2) General Multi-factor authentication requirements
- [ ] V6.6.1 (L2) Out-of-Band authentication mechanisms
- [ ] V6.6.2 (L2) Out-of-Band authentication mechanisms
- [ ] V6.6.3 (L2) Out-of-Band authentication mechanisms
- [ ] V6.8.1 (L2) Authentication with an Identity Provider
- [ ] V6.8.2 (L2) Authentication with an Identity Provider
- [ ] V6.8.3 (L2) Authentication with an Identity Provider
- [ ] V6.8.4 (L2) Authentication with an Identity Provider

## V7 Session Management

Better Auth sessions. Check expiry, revocation and secure cookie deployment.

- [ ] V7.1.1 (L2) Session Management Documentation
- [ ] V7.1.2 (L2) Session Management Documentation
- [ ] V7.1.3 (L2) Session Management Documentation
- [ ] V7.2.1 (L1) Fundamental Session Management Security
- [ ] V7.2.2 (L1) Fundamental Session Management Security
- [ ] V7.2.3 (L1) Fundamental Session Management Security
- [ ] V7.2.4 (L1) Fundamental Session Management Security
- [ ] V7.3.1 (L2) Session Timeout
- [ ] V7.3.2 (L2) Session Timeout
- [ ] V7.4.1 (L1) Session Termination
- [ ] V7.4.2 (L1) Session Termination
- [ ] V7.4.3 (L2) Session Termination
- [ ] V7.4.4 (L2) Session Termination
- [ ] V7.4.5 (L2) Session Termination
- [ ] V7.5.1 (L2) Defenses Against Session Abuse
- [ ] V7.5.2 (L2) Defenses Against Session Abuse
- [ ] V7.6.1 (L2) Federated Re-authentication
- [ ] V7.6.2 (L2) Federated Re-authentication

## V8 Authorization

Scoped permissions, RLS and queue isolation tests. Review all privileged operations.

- [ ] V8.1.1 (L1) Authorization Documentation
- [ ] V8.1.2 (L2) Authorization Documentation
- [ ] V8.2.1 (L1) General Authorization Design
- [ ] V8.2.2 (L1) General Authorization Design
- [ ] V8.2.3 (L2) General Authorization Design
- [ ] V8.3.1 (L1) Operation Level Authorization
- [ ] V8.4.1 (L2) Other Authorization Considerations

## V9 Self-contained Tokens

Review token consumers and signature, audience and expiry policies.

- [ ] V9.1.1 (L1) Token source and integrity
- [ ] V9.1.2 (L1) Token source and integrity
- [ ] V9.1.3 (L1) Token source and integrity
- [ ] V9.2.1 (L1) Token content
- [ ] V9.2.2 (L2) Token content
- [ ] V9.2.3 (L2) Token content
- [ ] V9.2.4 (L2) Token content

## V10 OAuth and OIDC

Review enabled GitHub and Google OAuth callbacks and redirect restrictions.

- [ ] V10.1.1 (L2) Generic OAuth and OIDC Security
- [ ] V10.1.2 (L2) Generic OAuth and OIDC Security
- [ ] V10.2.1 (L2) OAuth Client
- [ ] V10.2.2 (L2) OAuth Client
- [ ] V10.3.1 (L2) OAuth Resource Server
- [ ] V10.3.2 (L2) OAuth Resource Server
- [ ] V10.3.3 (L2) OAuth Resource Server
- [ ] V10.3.4 (L2) OAuth Resource Server
- [ ] V10.4.1 (L1) OAuth Authorization Server
- [ ] V10.4.2 (L1) OAuth Authorization Server
- [ ] V10.4.3 (L1) OAuth Authorization Server
- [ ] V10.4.4 (L1) OAuth Authorization Server
- [ ] V10.4.5 (L1) OAuth Authorization Server
- [ ] V10.4.6 (L2) OAuth Authorization Server
- [ ] V10.4.7 (L2) OAuth Authorization Server
- [ ] V10.4.8 (L2) OAuth Authorization Server
- [ ] V10.4.9 (L2) OAuth Authorization Server
- [ ] V10.4.10 (L2) OAuth Authorization Server
- [ ] V10.4.11 (L2) OAuth Authorization Server
- [ ] V10.5.1 (L2) OIDC Client
- [ ] V10.5.2 (L2) OIDC Client
- [ ] V10.5.3 (L2) OIDC Client
- [ ] V10.5.4 (L2) OIDC Client
- [ ] V10.5.5 (L2) OIDC Client
- [ ] V10.6.1 (L2) OpenID Provider
- [ ] V10.6.2 (L2) OpenID Provider
- [ ] V10.7.1 (L2) Consent Management
- [ ] V10.7.2 (L2) Consent Management
- [ ] V10.7.3 (L2) Consent Management

## V11 Cryptography

KeyVault and audit signatures. Check key rotation and recovery.

- [ ] V11.1.1 (L2) Cryptographic Inventory and Documentation
- [ ] V11.1.2 (L2) Cryptographic Inventory and Documentation
- [ ] V11.2.1 (L2) Secure Cryptography Implementation
- [ ] V11.2.2 (L2) Secure Cryptography Implementation
- [ ] V11.2.3 (L2) Secure Cryptography Implementation
- [ ] V11.3.1 (L1) Encryption Algorithms
- [ ] V11.3.2 (L1) Encryption Algorithms
- [ ] V11.3.3 (L2) Encryption Algorithms
- [ ] V11.4.1 (L1) Hashing and Hash-based Functions
- [ ] V11.4.2 (L2) Hashing and Hash-based Functions
- [ ] V11.4.3 (L2) Hashing and Hash-based Functions
- [ ] V11.4.4 (L2) Hashing and Hash-based Functions
- [ ] V11.5.1 (L2) Random Values
- [ ] V11.6.1 (L2) Public Key Cryptography

## V12 Secure Communication

HSTS and webhook HTTPS. Verify ingress TLS, certificates and internal channels.

- [ ] V12.1.1 (L1) General TLS Security Guidance
- [ ] V12.1.2 (L2) General TLS Security Guidance
- [ ] V12.1.3 (L2) General TLS Security Guidance
- [ ] V12.2.1 (L1) HTTPS Communication with External Facing Services
- [ ] V12.2.2 (L1) HTTPS Communication with External Facing Services
- [ ] V12.3.1 (L2) General Service to Service Communication Security
- [ ] V12.3.2 (L2) General Service to Service Communication Security
- [ ] V12.3.3 (L2) General Service to Service Communication Security
- [ ] V12.3.4 (L2) General Service to Service Communication Security

## V13 Configuration

Review deployment secrets, environment defaults and scanner output.

- [ ] V13.1.1 (L2) Configuration Documentation
- [ ] V13.2.1 (L2) Backend Communication Configuration
- [ ] V13.2.2 (L2) Backend Communication Configuration
- [ ] V13.2.3 (L2) Backend Communication Configuration
- [ ] V13.2.4 (L2) Backend Communication Configuration
- [ ] V13.2.5 (L2) Backend Communication Configuration
- [ ] V13.3.1 (L2) Secret Management
- [ ] V13.3.2 (L2) Secret Management
- [ ] V13.4.1 (L1) Unintended Information Leakage
- [ ] V13.4.2 (L2) Unintended Information Leakage
- [ ] V13.4.3 (L2) Unintended Information Leakage
- [ ] V13.4.4 (L2) Unintended Information Leakage
- [ ] V13.4.5 (L2) Unintended Information Leakage

## V14 Data Protection

Review trace redaction, exports, backups and retention settings.

- [ ] V14.1.1 (L2) Data Protection Documentation
- [ ] V14.1.2 (L2) Data Protection Documentation
- [ ] V14.2.1 (L1) General Data Protection
- [ ] V14.2.2 (L2) General Data Protection
- [ ] V14.2.3 (L2) General Data Protection
- [ ] V14.2.4 (L2) General Data Protection
- [ ] V14.3.1 (L1) Client-side Data Protection
- [ ] V14.3.2 (L2) Client-side Data Protection
- [ ] V14.3.3 (L2) Client-side Data Protection

## V15 Secure Coding and Architecture

Review STRIDE boundaries, dependency provenance and service separation.

- [ ] V15.1.1 (L1) Secure Coding and Architecture Documentation
- [ ] V15.1.2 (L2) Secure Coding and Architecture Documentation
- [ ] V15.1.3 (L2) Secure Coding and Architecture Documentation
- [ ] V15.2.1 (L1) Security Architecture and Dependencies
- [ ] V15.2.2 (L2) Security Architecture and Dependencies
- [ ] V15.2.3 (L2) Security Architecture and Dependencies
- [ ] V15.3.1 (L1) Defensive Coding
- [ ] V15.3.2 (L2) Defensive Coding
- [ ] V15.3.3 (L2) Defensive Coding
- [ ] V15.3.4 (L2) Defensive Coding
- [ ] V15.3.5 (L2) Defensive Coding
- [ ] V15.3.6 (L2) Defensive Coding
- [ ] V15.3.7 (L2) Defensive Coding

## V16 Security Logging and Error Handling

Review audit events, log redaction, alert routing and incident response.

- [ ] V16.1.1 (L2) Security Logging Documentation
- [ ] V16.2.1 (L2) General Logging
- [ ] V16.2.2 (L2) General Logging
- [ ] V16.2.3 (L2) General Logging
- [ ] V16.2.4 (L2) General Logging
- [ ] V16.2.5 (L2) General Logging
- [ ] V16.3.1 (L2) Security Events
- [ ] V16.3.2 (L2) Security Events
- [ ] V16.3.3 (L2) Security Events
- [ ] V16.3.4 (L2) Security Events
- [ ] V16.4.1 (L2) Log Protection
- [ ] V16.4.2 (L2) Log Protection
- [ ] V16.4.3 (L2) Log Protection
- [ ] V16.5.1 (L2) Error Handling
- [ ] V16.5.2 (L2) Error Handling
- [ ] V16.5.3 (L2) Error Handling

## V17 WebRTC

Confirm whether the deployment uses WebRTC before assessing applicability.

- [ ] V17.1.1 (L2) TURN Server
- [ ] V17.2.1 (L2) Media
- [ ] V17.2.2 (L2) Media
- [ ] V17.2.3 (L2) Media
- [ ] V17.2.4 (L2) Media
- [ ] V17.3.1 (L2) Signaling
- [ ] V17.3.2 (L2) Signaling
