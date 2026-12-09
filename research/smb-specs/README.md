# SMB Protocol Reference Specifications

Local reference copies of the official Microsoft Open Specifications and IETF RFCs used when implementing `sdk/system/smb/`.

Downloaded PDFs and extracted text files are gitignored so the repository stays lean and does not redistribute Microsoft PDFs. Run `fetch.sh` to populate this directory locally:

```sh
bash research/smb-specs/fetch.sh
```

## Included Specifications

### Microsoft Open Specifications
- `[MS-SMB2]` — Server Message Block (SMB) Protocol Versions 2 and 3
- `[MS-CIFS]` — Common Internet File System (CIFS) Protocol (SMB1 core)
- `[MS-SMB]` — Server Message Block (SMB) Protocol (SMB1 extensions)
- `[MS-NLMP]` — NT LAN Manager (NTLM) Authentication Protocol
- `[MS-SPNG]` — Simple and Protected GSS-API Negotiation Mechanism (SPNEGO) Extension
- `[MS-FSCC]` — File System Control Codes (`File*Information` / `FileFs*Information`)
- `[MS-SRVS]` — Server Service Remote Protocol (`\PIPE\srvsvc` `NetrShareEnum`)
- `[MS-RAP]` — Remote Administration Protocol (`\PIPE\LANMAN` `NetShareEnum`)
- `[MS-BRWS]` — Common Internet File System (CIFS) Browser Protocol (`\MAILSLOT\BROWSE`)
- `[MS-RPCE]` — Remote Procedure Call Protocol Extensions (DCE/RPC + NDR)
- `[MS-DTYP]` — Windows Data Types (`FILETIME`, SIDs, security descriptors)
- `[MS-ERREF]` — Windows Error Codes (`NTSTATUS` and DOS errors)

### IETF RFCs
- `rfc1001` — Protocol Standard for a NetBIOS Service on a TCP/UDP Transport: Concepts and Methods
- `rfc1002` — Protocol Standard for a NetBIOS Service on a TCP/UDP Transport: Detailed Specifications
- `rfc4178` — The Simple and Protected GSS-API Negotiation Mechanism (SPNEGO)
- `rfc6762` — Multicast DNS (mDNS)
- `rfc6763` — DNS-Based Service Discovery (DNS-SD)
