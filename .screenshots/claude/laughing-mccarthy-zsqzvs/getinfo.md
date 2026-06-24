# Get Info — file size row

**Shows:** Before the Get Info (properties) window had no Size row; after it shows the file's byte size (resolved by reading the blob for static `file:`-backed entries that carry no cheap size field).
**Area:** js/properties-window.js
**Used in:** PR (get info file size) · commit pending
**Captured:** 2026-06-24

<table>
  <tr><th>Before</th><th>After</th></tr>
  <tr>
    <td><img src="./getinfo-before.png" alt="Get Info without a Size row"></td>
    <td><img src="./getinfo-after.png" alt="Get Info showing Size 56.5 KB"></td>
  </tr>
</table>
