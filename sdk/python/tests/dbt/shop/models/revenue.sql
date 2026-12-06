{{ config(materialized='table', tags=['daily']) }}
select o.region, r.name, sum(o.amount) as revenue
from {{ ref('paid_orders') }} o join {{ ref('regions') }} r on r.code = o.region
group by all
order by o.region
