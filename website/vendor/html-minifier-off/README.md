# HTML minifier replacement

Every published version of `html-minifier-terser` up to 8.0.0 has open security advisories and no fixed release. Docusaurus and `html-webpack-plugin` use it only to shrink the built HTML pages. This replacement returns each page unchanged, which is also what Docusaurus does when `SKIP_HTML_MINIFICATION=true` is set. JavaScript and CSS files are still minified.

The website's npm override installs the packed replacement. Remove it when a fixed `html-minifier-terser` is available or Docusaurus no longer depends on it.

To regenerate the checked-in package, run `npm pack ./website/vendor/html-minifier-off --pack-destination website/vendor` from the repository root, then update the lockfile.
