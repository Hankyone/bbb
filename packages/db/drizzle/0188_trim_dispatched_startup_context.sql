UPDATE `threads`
SET `startup_context` = json_object('kind', 'dispatched', 'fork', json_extract(`startup_context`, '$.request.fork'))
WHERE CASE WHEN json_valid(`startup_context`) THEN json_extract(`startup_context`, '$.kind') END = 'dispatched';
