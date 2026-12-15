output "public_ip" {
  value = oci_core_instance.k3s.public_ip
}

output "ssh" {
  value = "ssh ubuntu@${oci_core_instance.k3s.public_ip}"
}

output "url" {
  value = "https://${var.duckdns_subdomain}.duckdns.org"
}
