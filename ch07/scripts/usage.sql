-- 入口ごとに、Worker の呼び出しと、D1 で読んだ行・書いた行を足す。手元のトレースに問い合わせる。
SELECT
  json_extract(root.attributes, '$."http.request.method"') AS method,
  json_extract(root.attributes, '$."url.path"') AS path,
  count(DISTINCT root.trace_id) AS calls,
  total(json_extract(d1.attributes, '$."cloudflare.d1.response.rows_read"')) AS rows_read,
  total(json_extract(d1.attributes, '$."cloudflare.d1.response.rows_written"')) AS rows_written
FROM spans AS root
LEFT JOIN spans AS d1 ON d1.trace_id = root.trace_id AND d1.name LIKE 'd1_%'
WHERE root.parent_id IS NULL
GROUP BY method, path
ORDER BY min(root.start_ms);
