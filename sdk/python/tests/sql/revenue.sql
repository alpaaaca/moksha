-- Revenue per region for one day.
select region, sum(amount) as revenue
from {{ input("orders") }}
where day = {{ partition }}
group by all
order by region
