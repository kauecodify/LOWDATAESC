# =============================================================================
# OpenTofu - Data Center Soberano AGU (whitelabels/AGU)
# Provisiona, on-premises (sem provedor de nuvem estrangeira), a frota de nos
# do cenario LOWDATAESC: control plane K8s endurecido, nos de armazenamento
# distribuido (OSD), nos de aplicacao core e nos de GPU para IA air-gapped.
# Imutabilidade: buckets MinIO/S3-compativel com Object Lock COMPLIANCE 7 anos
# (WORM) para trilha de auditoria e documentos sob segredo de justica.
# =============================================================================

terraform {
  required_version = ">= 1.6.0"

  required_providers {
    libvirt = {
      source  = "dmacvicar/libvirt"
      version = "~> 0.8.1"
    }
    minio = {
      source  = "aminueza/minio"
      version = "~> 3.1.0"
    }
  }
}

provider "libvirt" {
  uri = var.libvirt_uri # qemu+unix:///system (hipervisor soberano local)
}

provider "minio" {
  minio_server   = var.minio_endpoint # storage.agu.gov.br.internal:9000
  minio_user     = var.minio_access_key
  minio_password = var.minio_secret_key
  minio_ssl      = true
}

locals {
  # Referencia de escala do manifesto (2 bi docs, 100k usuarios, 110k intima/dia)
  documents_total     = 2000000000
  avg_document_kb     = 512
  replication_factor  = 3
  logical_tib         = (local.documents_total * local.avg_document_kb) / pow(1024, 4)
  raw_with_replica_tib = local.logical_tib * local.replication_factor * 1.2 # +20% staging WORM

  common_labels = {
    whitelabel  = "AGU"
    platform    = "LOWDATAESC"
    data_center = "DC-AGU-BRASILIA-01"
    managed_by  = "opentofu"
  }
}

# Rede isolada (air-gap logico): sem NAT de saida para internet publica
resource "libvirt_network" "sovereign_net" {
  name      = "agu-sovereign-net"
  mode      = "none" # isolada — sem uplink externo
  addresses = ["10.66.0.0/16"]
  dhcp {
    enabled = true
  }
  dns {
    enabled = true
  }
}

# Imagem base endurecida (Ubuntu 22.04 LTS / FIPS kernel modules habilitados)
resource "libvirt_volume" "base_image" {
  name   = "agu-base.qcow2"
  pool   = var.storage_pool
  source = var.base_image_path
  format = "qcow2"
}

# Control plane Kubernetes endurecido (3 nos, etcd quorum)
resource "libvirt_volume" "control_plane" {
  count          = 3
  name           = "agu-control-plane-${count.index}.qcow2"
  pool           = var.storage_pool
  base_volume_id = libvirt_volume.base_image.id
  size           = 214748364800 # 200 GiB
  format         = "qcow2"
}

resource "libvirt_domain" "control_plane" {
  count  = 3
  name   = "agu-cp-${count.index}"
  memory = 32768
  vcpu   = 8

  network_interface {
    network_id = libvirt_network.sovereign_net.id
    hostname   = "agu-cp-${count.index}"
  }

  disk {
    volume_id = libvirt_volume.control_plane[count.index].id
  }

  cloudinit = libvirt_cloudinit_disk.common_cloudinit[count.index].id
}

# Nos de armazenamento distribuido (OSD Ceph + gateway MinIO) - zona DADOS_SIGILOSOS
resource "libvirt_volume" "storage_osd" {
  count          = 6 # >= ceil(raw_with_replica_tib / usable_per_node)
  name           = "agu-osd-${count.index}.qcow2"
  pool           = var.storage_pool
  base_volume_id = libvirt_volume.base_image.id
  size           = 4294967296000 # 4 TiB por no OSD
  format         = "qcow2"
}

resource "libvirt_domain" "storage_osd" {
  count  = 6
  name   = "agu-osd-${count.index}"
  memory = 65536
  vcpu   = 16

  network_interface {
    network_id = libvirt_network.sovereign_net.id
    hostname   = "agu-osd-${count.index}"
  }

  disk {
    volume_id = libvirt_volume.storage_osd[count.index].id
  }

  cloudinit = libvirt_cloudinit_disk.common_cloudinit[count.index].id
}

# Nos de aplicacao core (zona APLICACAO_CORE)
resource "libvirt_volume" "app_core" {
  count          = 4
  name           = "agu-app-${count.index}.qcow2"
  pool           = var.storage_pool
  base_volume_id = libvirt_volume.base_image.id
  size           = 429496729600 # 400 GiB
  format         = "qcow2"
}

resource "libvirt_domain" "app_core" {
  count  = 4
  name   = "agu-app-${count.index}"
  memory = 65536
  vcpu   = 32

  network_interface {
    network_id = libvirt_network.sovereign_net.id
    hostname   = "agu-app-${count.index}"
  }

  disk {
    volume_id = libvirt_volume.app_core[count.index].id
  }

  cloudinit = libvirt_cloudinit_disk.common_cloudinit[count.index].id
}

# Nos de GPU para IA soberana (zona IA_GPU) - passthrough de GPU fisica
resource "libvirt_domain" "gpu_inference" {
  count  = var.gpu_node_count
  name   = "agu-gpu-${count.index}"
  memory = 1048576 # 1 TiB RAM (LLM local de grande porte)
  vcpu   = 128

  network_interface {
    network_id = libvirt_network.sovereign_net.id
    hostname   = "agu-gpu-${count.index}"
  }

  disk {
    volume_id = libvirt_volume.base_image.id
  }

  hostdev {
    # GPU alocada exclusivamente ao no (sem compartilhamento, sem egress)
    type            = "pci"
    managed         = true
    source {
      address {
        domain = "0x0000"
        bus    = element(var.gpu_pci_bus, count.index)
        slot   = "0x00"
        function = "0x0"
      }
    }
  }

  cloudinit = libvirt_cloudinit_disk.common_cloudinit[count.index].id
}

resource "libvirt_cloudinit_disk" "common_cloudinit" {
  count     = 3 + 6 + 4 + var.gpu_node_count
  name      = "agu-cloudinit-${count.index}.iso"
  pool      = var.storage_pool
  user_data = templatefile("${path.module}/cloud-init.yaml.tpl", {
    node_role = count.index < 3 ? "control-plane" : count.index < 9 ? "storage-osd" : count.index < 13 ? "app-core" : "gpu-inference"
  })
  network_config = templatefile("${path.module}/network-config.yaml.tpl", {
    # Sem gateway de internet: rota default ausente (air-gap forcado na rede)
    nameserver = "10.66.0.10" # resolver soberano interno
  })
}

# -----------------------------------------------------------------------------
# Armazenamento imutavel (WORM) - Object Lock COMPLIANCE, retencao 7 anos
# -----------------------------------------------------------------------------
resource "minio_s3_bucket" "audit_worm" {
  bucket = "lowdataesc-agu-audit-worm"
  acl    = "private"

  object_lock_configuration {
    object_lock_enabled = "Enabled"
    rule {
      default_retention {
        mode = "COMPLIANCE" # nao pode ser encurtada nem removida
        days = 2555         # 7 anos
      }
    }
  }
}

resource "minio_s3_bucket" "secret_justice_docs" {
  bucket = "lowdataesc-agu-sigilo-justica"
  acl    = "private"

  object_lock_configuration {
    object_lock_enabled = "Enabled"
    rule {
      default_retention {
        mode = "COMPLIANCE"
        days = 2555
      }
    }
  }
}

resource "minio_s3_bucket_versioning" "audit_worm_versioning" {
  bucket = minio_s3_bucket.audit_worm.bucket

  versioning_configuration {
    status = "Enabled"
  }
}

output "sovereign_network_id" {
  value = libvirt_network.sovereign_net.id
}

output "worm_buckets" {
  value = [
    minio_s3_bucket.audit_worm.bucket,
    minio_s3_bucket.secret_justice_docs.bucket,
  ]
}

output "raw_with_replica_tib" {
  value = round(local.raw_with_replica_tib, 2)
}
