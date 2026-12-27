-- 要求ごとに、D1 で読んだ行と書いた行を足す。手元のトレースに問い合わせる。
SELECT
  json_extract(root.attributes, '$."url.path"') AS path,
  sum(json_extract(d1.attributes, '$."cloudflare.d1.response.rows_read"')) AS rows_read,
  sum(json_extract(d1.attributes, '$."cloudflare.d1.response.rows_written"')) AS rows_written
FROM spans AS d1
JOIN spans AS root ON root.trace_id = d1.trace_id AND root.parent_id IS NULL
WHERE d1.name LIKE 'd1_%'
GROUP BY d1.trace_id
ORDER BY root.start_ms;
