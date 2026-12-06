select order_id, region, amount from {{ source('raw', 'orders') }}
