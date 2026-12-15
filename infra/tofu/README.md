# OpenTofu: the free Oracle Cloud VM

Creates one Always Free Ampere A1 VM (2 OCPU, 12 GB) with its own network, opens HTTP and HTTPS,
installs k3s, Helm and cert-manager on first boot, and keeps a DuckDNS hostname pointed at it.

**Status:** written and formatted, not applied. Applying it needs your own Oracle Cloud account
(sign-up asks for a credit or debit card as an identity check) and a DuckDNS token.

```powershell
tofu init
```

```powershell
tofu apply -var-file=triage.tfvars
```

`triage.tfvars` (keep it out of git) sets `tenancy_ocid`, `user_ocid`, `fingerprint`,
`private_key_path`, `region`, `compartment_ocid`, `ssh_public_key`, `admin_cidr`,
`duckdns_subdomain` and `duckdns_token`.

Notes:

- The DuckDNS token travels in the instance's cloud-init metadata. Anyone who can read the
  instance metadata can read it. Rotate it in DuckDNS if that matters to you.
- A1 capacity varies by availability domain. If the launch fails with "out of capacity",
  set `availability_domain_index` to another value and apply again.
- After boot, copy `/etc/rancher/k3s/k3s.yaml`, point its server address at the public IP, and
  store it base64-encoded as the `KUBECONFIG_B64` repository secret for the deploy workflow.
