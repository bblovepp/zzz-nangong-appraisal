import base64
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from PIL import Image

from settlement import read_settlement
from settlement_store import Settlements


class SettlementTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Settlements()
        self.store.path = Path(temp.name) / 'test.sqlite3'
        out = BytesIO()
        Image.new('RGB',(20,20),'blue').save(out,'JPEG')
        self.photo = out.getvalue()
        self.data = dict(action='save',day='2026-12-13',counts=[[1,6],[10,16],[18,59],[6,16],[3,12]],
                         value=6815050,cost=6220000,active=True,
                         photo='data:image/jpeg;base64,' + base64.b64encode(self.photo).decode())

    def test_persistence_edit_and_delete(self):
        self.store.change(self.data)
        another = Settlements()
        another.path = self.store.path
        row, = another.records()
        self.assertEqual(another.image(row['id']),self.photo)
        self.assertNotIn('photo',row)
        with self.assertRaisesRegex(ValueError,'已保存'):
            another.change(self.data)
        another.change(dict(row,action='save',active=False,note='待核对'))
        with self.assertRaisesRegex(ValueError,'其他窗口'):
            self.store.change(dict(row,action='delete'))
        edited, = self.store.records()
        self.assertFalse(edited['active'])
        self.assertEqual(edited['note'],'待核对')
        self.assertEqual(self.store.image(edited['id']),self.photo)
        self.store.change(dict(edited,action='delete'))
        self.assertEqual(another.records(),[])
        self.assertIsNone(another.image(row['id']))

    def test_only_confirmed_nonempty_boards(self):
        blank = [[0,0]]*5
        for pairs in [blank,[[11,11]]*4,[[1,0]]*5,[[0,2]]*5,[[22,25]]*5,[[1,13]]*5]:
            with self.assertRaises(ValueError):
                self.store.change(dict(self.data,counts=pairs))
        self.store.change(dict(self.data,counts=blank,active=False))
        self.assertFalse(self.store.records()[0]['active'])

    def test_unrelated_screen_is_not_a_settlement(self):
        with self.assertRaises(ValueError):
            read_settlement(Image.new('RGB',(1280,720),'white'))
