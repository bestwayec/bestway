from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0040_vocab_sm2_srs_and_collocations'),
    ]

    operations = [
        migrations.AddField(
            model_name='vocabularyhomeworksession',
            name='violations',
            field=models.JSONField(blank=True, default=list),
        ),
    ]
