// Starter infrastructure-as-code files for C:\Lab (Phase 6): a Bicep file
// for New-AzResourceGroupDeployment and a Terraform configuration.

export const MAIN_BICEP = `// Bicep starter: a virtual network with two subnets and a network security
// group, deployed into an existing resource group.
//
//   Connect-AzAccount                       # as the Azure administrator persona
//   New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -WhatIf
//   New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep
//
// Azure > Deployments in the lab runs the same what-if and deployment.

@description('Location for all resources (defaults to the resource group location).')
param location string = resourceGroup().location

@description('Prefix for resource names.')
@minLength(3)
@maxLength(12)
param prefix string = 'bicep'

var addressSpace = '10.43.0.0/16'
var subnets = [
  {
    name: 'snet-web'
    prefix: '10.43.1.0/24'
  }
  {
    name: 'snet-app'
    prefix: '10.43.2.0/24'
  }
]

resource nsg 'Microsoft.Network/networkSecurityGroups@2023-11-01' = {
  name: 'nsg-\${prefix}-web'
  location: location
  properties: {
    securityRules: [
      {
        name: 'Allow-HTTPS-Inbound'
        properties: {
          priority: 110
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: 'Internet'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '443'
        }
      }
    ]
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2023-11-01' = {
  name: 'vnet-\${prefix}'
  location: location
  properties: {
    addressSpace: {
      addressPrefixes: [
        addressSpace
      ]
    }
    subnets: [for s in subnets: {
      name: s.name
      properties: {
        addressPrefix: s.prefix
        networkSecurityGroup: s.name == 'snet-web' ? { id: nsg.id } : null
      }
    }]
  }
}

output vnetId string = vnet.id
output webSubnetId string = vnet.properties.subnets[0].id
`;

export const MAIN_TF = `# Terraform starter: a resource group with a virtual network, two subnets
# and a network security group.
#
#   Set-Location C:\\Lab
#   Connect-AzAccount                        # as the Azure administrator persona
#   $env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id
#   terraform init
#   terraform plan
#   terraform apply -auto-approve            # the console can't answer the yes prompt
#   terraform destroy -auto-approve          # when you've finished
#
# State is kept in C:\\Lab\\terraform.tfstate: terraform state list / show read it.

terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}
  # azurerm 4.x needs a subscription: it comes from $env:ARM_SUBSCRIPTION_ID.
}

variable "location" {
  type        = string
  description = "Azure region. The Allowed locations policy permits uksouth and ukwest."
  default     = "uksouth"
}

variable "prefix" {
  type    = string
  default = "tf-lab"
}

locals {
  tags = {
    CostCentre = "IT-LAB" # Azure Policy requires a CostCentre tag on resource groups
    ManagedBy  = "Terraform"
  }
  subnets = {
    web = "10.42.1.0/24"
    app = "10.42.2.0/24"
  }
}

resource "azurerm_resource_group" "lab" {
  name     = "rg-\${var.prefix}"
  location = var.location
  tags     = local.tags
}

resource "azurerm_virtual_network" "lab" {
  name                = "vnet-\${var.prefix}"
  location            = azurerm_resource_group.lab.location
  resource_group_name = azurerm_resource_group.lab.name
  address_space       = ["10.42.0.0/16"]
  tags                = local.tags
}

resource "azurerm_subnet" "lab" {
  for_each             = local.subnets
  name                 = "snet-\${each.key}"
  resource_group_name  = azurerm_resource_group.lab.name
  virtual_network_name = azurerm_virtual_network.lab.name
  address_prefixes     = [each.value]
}

resource "azurerm_network_security_group" "web" {
  name                = "nsg-\${var.prefix}-web"
  location            = azurerm_resource_group.lab.location
  resource_group_name = azurerm_resource_group.lab.name
  tags                = local.tags

  security_rule {
    name                       = "Allow-HTTPS-Inbound"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "Internet"
    destination_address_prefix = "*"
  }
}

resource "azurerm_subnet_network_security_group_association" "web" {
  subnet_id                 = azurerm_subnet.lab["web"].id
  network_security_group_id = azurerm_network_security_group.web.id
}

output "resource_group_id" {
  value = azurerm_resource_group.lab.id
}

output "subnet_ids" {
  value = { for name, subnet in azurerm_subnet.lab : name => subnet.id }
}
`;
