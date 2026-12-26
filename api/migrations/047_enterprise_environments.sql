-- Skeler Labs — Enterprise Environments category.
--
-- Enterprise Environments holds labs that rebuild the architectures run at
-- large technology companies: control planes, service meshes, corporate
-- identity and data platforms. Like Advance Labs, the collection is unlocked
-- by the Advance Labs subscription.

alter table labs drop constraint if exists labs_category_check;
alter table labs add constraint labs_category_check
    check (category in ('Web', 'Network', 'Linux', 'Windows', 'Advance Labs', 'Enterprise Environments'));
