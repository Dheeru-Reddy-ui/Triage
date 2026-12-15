variable "tenancy_ocid" { type = string }
variable "user_ocid" { type = string }
variable "fingerprint" { type = string }
variable "private_key_path" { type = string }
variable "region" { type = string }

variable "compartment_ocid" {
  type        = string
  description = "Compartment for every resource; the tenancy OCID works for a personal account."
}

variable "ssh_public_key" {
  type        = string
  description = "Public key allowed to SSH in as ubuntu."
}

variable "admin_cidr" {
  type        = string
  description = "Address range allowed to reach SSH (22) and the Kubernetes API (6443), e.g. your IP/32."
}

variable "duckdns_subdomain" {
  type        = string
  description = "DuckDNS subdomain, without .duckdns.org."
}

variable "duckdns_token" {
  type      = string
  sensitive = true
}

# Always Free: Ampere A1 up to 2 OCPU / 12 GB in total (since 15 Jun 2026) and 200 GB of block storage.
variable "ocpus" {
  type    = number
  default = 2
}

variable "memory_gbs" {
  type    = number
  default = 12
}

variable "boot_volume_gbs" {
  type    = number
  default = 100
}

variable "availability_domain_index" {
  type        = number
  default     = 0
  description = "A1 capacity differs per availability domain; try another index if launch fails."
}

variable "k3s_version" {
  type    = string
  default = "v1.37.3+k3s1"
}

variable "cert_manager_version" {
  type    = string
  default = "v1.21.3"
}
